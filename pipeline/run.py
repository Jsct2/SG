"""Run the whole v5 data pipeline: fetch, clean, build, validate.

    python pipeline/run.py             # download what is missing, then rebuild everything
    python pipeline/run.py --offline   # rebuild data/clean and data/dataset from data/raw, no network

Each step can also run alone (python pipeline/0N_*.py) and stops the run if it fails.
"""
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
STEPS = ["01_fetch_summaries.py", "02_fetch_comments.py", "03_clean.py", "04_build_dataset.py", "05_validate.py"]


def main():
    offline = "--offline" in sys.argv
    for step in STEPS:
        args = [sys.executable, str(HERE / step)]
        if offline and step.startswith(("01", "02")):
            args.append("--offline")
        print(f"== {step}", flush=True)
        if subprocess.run(args).returncode:
            sys.exit(f"{step} failed; later steps were not run.")


if __name__ == "__main__":
    main()
