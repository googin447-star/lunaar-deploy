import os
import shutil
import subprocess
import tempfile
import threading
import uuid
import zipfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from fastapi import FastAPI, File, Header, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from starlette.background import BackgroundTask

APP = FastAPI(title="REN//PLAY Ren'Py Builder")
APP.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["POST", "GET", "OPTIONS"],
    allow_headers=["content-type", "x-build-password"],
)
SDK = Path(os.environ.get("RENPY_SDK", "/opt/renpy"))
PASSWORD = os.environ.get("BUILD_PASSWORD", "")
MAX_UPLOAD = 2 * 1024 * 1024 * 1024
MAX_EXPANDED = 3 * 1024 * 1024 * 1024
TIMEOUT = int(os.environ.get("BUILD_TIMEOUT", "1800"))
JOBS = {}
LOCK = threading.Lock()
POOL = ThreadPoolExecutor(max_workers=1)

def cleanup(path: str):
    shutil.rmtree(path, ignore_errors=True)

def safe_extract(archive: zipfile.ZipFile, destination: Path):
    total = 0
    for item in archive.infolist():
        raw = item.filename.replace("\\", "/")
        parts = [part for part in raw.split("/") if part not in ("", ".")]
        if not parts or raw.startswith("/") or any(part == ".." for part in parts):
            raise ValueError("The ZIP contains an unsafe file path.")
        mode = item.external_attr >> 16
        if (mode & 0o170000) == 0o120000:
            raise ValueError("Symbolic links are not supported in project ZIPs.")
        total += item.file_size
        if total > MAX_EXPANDED:
            raise ValueError("The uncompressed project is larger than the 3 GB build limit.")
        target = destination.joinpath(*parts)
        if item.is_dir():
            target.mkdir(parents=True, exist_ok=True)
            continue
        target.parent.mkdir(parents=True, exist_ok=True)
        with archive.open(item) as source, target.open("wb") as output:
            shutil.copyfileobj(source, output)

def find_project(root: Path) -> Path:
    candidates = []
    for game_dir in root.rglob("game"):
        if not game_dir.is_dir():
            continue
        if any(game_dir.glob("*.rpy")) or any(game_dir.glob("*.rpyc")):
            candidates.append(game_dir.parent)
    if not candidates:
        raise ValueError("No Ren'Py project found. Upload the full project ZIP or folder, including its game/ directory and scripts.")
    candidates.sort(key=lambda path: len(path.parts))
    return candidates[0]

def make_export_zip(web_dir: Path, output: Path):
    with zipfile.ZipFile(output, "w", compression=zipfile.ZIP_STORED, allowZip64=True) as archive:
        for path in web_dir.rglob("*"):
            if path.is_file():
                archive.write(path, path.relative_to(web_dir).as_posix())

def run_build(job_id: str, work: str):
    workdir = Path(work)
    try:
        with LOCK:
            JOBS[job_id]["state"] = "building"
            JOBS[job_id]["message"] = "Preparing project"
        source = workdir / "source"
        source.mkdir()
        try:
            with zipfile.ZipFile(workdir / "project.zip") as archive:
                safe_extract(archive, source)
        except zipfile.BadZipFile:
            raise ValueError("The uploaded file is not a valid ZIP archive.")
        project_dir = find_project(source)
        destination = workdir / "built"
        destination.mkdir()
        env = os.environ.copy()
        env.update({"SDL_VIDEODRIVER": "x11", "SDL_AUDIODRIVER": "dummy", "RENPY_PLATFORM": "web"})
        command = ["xvfb-run", "-a", str(SDK / "renpy.sh"), "launcher", "web_build", str(project_dir), "--destination", str(destination)]
        with LOCK:
            JOBS[job_id]["message"] = "Running Ren'Py Web build"
        try:
            result = subprocess.run(command, cwd=SDK, env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, timeout=TIMEOUT)
        except subprocess.TimeoutExpired:
            raise ValueError("Ren'Py build timed out. Try a smaller project or increase BUILD_TIMEOUT.")
        if result.returncode != 0:
            log = (result.stdout or "Ren'Py did not provide build output.")[-10000:]
            raise ValueError("Ren'Py could not build this project. Check project errors and Web compatibility.\n\n" + log)
        index_files = list(destination.rglob("index.html"))
        web_dirs = [item.parent for item in index_files if any((item.parent / name).exists() for name in ("game.data", "game.zip", "game.js"))]
        if not web_dirs:
            raise ValueError("Ren'Py reported success, but no Web export was found.")
        export_zip = workdir / "renpy-web-export.zip"
        make_export_zip(web_dirs[0], export_zip)
        with LOCK:
            JOBS[job_id].update({"state": "complete", "message": "Web export ready", "file": str(export_zip)})
    except Exception as error:
        with LOCK:
            JOBS[job_id].update({"state": "failed", "message": str(error)[-12000:]})
        cleanup(work)
    finally:
        pass

def check_password(value: str):
    if not PASSWORD or value != PASSWORD:
        raise HTTPException(401, "Builder password is missing or incorrect.")

@APP.get("/health")
def health():
    return {"ok": True, "service": "renplay-builder", "renpy_sdk": (SDK / "renpy.sh").exists() and (SDK / "web").exists()}

@APP.post("/convert", status_code=202)
async def convert(project: UploadFile = File(...), x_build_password: str = Header(default="")):
    check_password(x_build_password)
    if not project.filename or not project.filename.lower().endswith(".zip"):
        raise HTTPException(400, "Upload the complete Ren'Py project as a ZIP archive.")
    if not (SDK / "renpy.sh").exists() or not (SDK / "web").exists():
        raise HTTPException(503, "The Ren'Py SDK or Web support is missing from the builder image.")
    work = tempfile.mkdtemp(prefix="renplay-")
    source_zip = Path(work) / "project.zip"
    size = 0
    try:
        with source_zip.open("wb") as output:
            while True:
                chunk = await project.read(1024 * 1024)
                if not chunk:
                    break
                size += len(chunk)
                if size > MAX_UPLOAD:
                    raise HTTPException(413, "Project ZIP exceeds the 2 GB upload limit.")
                output.write(chunk)
    except Exception:
        cleanup(work)
        raise
    finally:
        await project.close()
    job_id = str(uuid.uuid4())
    with LOCK:
        JOBS[job_id] = {"state": "queued", "message": "Waiting for builder", "work": work}
    POOL.submit(run_build, job_id, work)
    return {"jobId": job_id, "state": "queued"}

@APP.get("/jobs/{job_id}")
def job_status(job_id: str, x_build_password: str = Header(default="")):
    check_password(x_build_password)
    with LOCK:
        job = JOBS.get(job_id)
        if not job:
            raise HTTPException(404, "Build job not found. It may have expired after a builder restart.")
        return {"jobId": job_id, "state": job["state"], "message": job["message"]}

@APP.get("/jobs/{job_id}/download")
def job_download(job_id: str, x_build_password: str = Header(default="")):
    check_password(x_build_password)
    with LOCK:
        job = JOBS.get(job_id)
        if not job:
            raise HTTPException(404, "Build job not found.")
        if job["state"] != "complete" or not job.get("file"):
            raise HTTPException(409, "The Web export is not ready yet.")
        file_path = job["file"]
        work = job["work"]
        del JOBS[job_id]
    return FileResponse(
        file_path,
        media_type="application/zip",
        filename="renpy-web-export.zip",
        background=BackgroundTask(cleanup, work),
    )
