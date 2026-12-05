"""Build the dev packs and run the BDS tests, one run at a time (a lock in .cache/), for several people or agents
working in this checkout at once.

    python tools/devrun.py                       # convert --dev, then every test
    python tools/devrun.py sifter oil_lamp       # only these tests (names as in scripts/test/t_*.js)
    python tools/devrun.py --build-only          # convert --dev only (still under the lock)

When tools/interactive_blocks.txt changes in a run, the packs are built and tested once more."""
import os, subprocess, sys, time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
LOCK = ROOT / ".cache/devrun.lock"
STALE = 25 * 60

def lock():
    LOCK.parent.mkdir(exist_ok=True)
    said = False
    while True:
        try:
            fd = os.open(LOCK, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
            os.write(fd, f"{os.getpid()} {time.time()}".encode())
            os.close(fd)
            return
        except FileExistsError:
            try:
                if time.time() - LOCK.stat().st_mtime > STALE:
                    LOCK.unlink()
                    continue
            except FileNotFoundError:
                continue
            if not said:
                print("waiting for another build/test run to finish...", flush=True)
                said = True
            time.sleep(5)

def sh(*args):
    return subprocess.run([sys.executable, *args], cwd=ROOT).returncode

def main():
    args = sys.argv[1:]
    build_only = "--build-only" in args
    names = [a for a in args if not a.startswith("--")]
    cmds = ["--cmd", "scriptevent nookworks:test " + " ".join(names or ["all"])]
    # checked as modules (.mjs copies): `node --check x.js` may parse a file as a script and miss module-only errors
    # such as a name both imported and declared
    import shutil, tempfile
    bad = []
    with tempfile.TemporaryDirectory() as tmp:
        for f in sorted((ROOT / "scripts").rglob("*.js")):
            m = Path(tmp) / (f.stem + ".mjs")
            shutil.copyfile(f, m)
            if subprocess.run(["node", "--check", str(m)], capture_output=True).returncode:
                bad.append(str(f.relative_to(ROOT)))
    if bad:
        print("syntax errors (node --check) in:", ", ".join(bad)); return 1
    lock()
    try:
        for attempt in range(2):
            inter = (ROOT / "tools/interactive_blocks.txt").read_text() if (ROOT / "tools/interactive_blocks.txt").exists() else ""
            if sh("tools/convert.py", "--dev"):
                print("convert failed"); return 1
            if build_only:
                return 0
            rc = sh("tools/bds.py", "run", *cmds)
            if (ROOT / "tools/interactive_blocks.txt").read_text() == inter or attempt:
                return rc
            print("rebuilding with the new interactive block list", flush=True)
    finally:
        try:
            LOCK.unlink()
        except FileNotFoundError:
            pass

if __name__ == "__main__":
    sys.exit(main())
