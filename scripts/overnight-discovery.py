"""Sequential overnight dispatcher; all times are Eastern."""
import os
import json
import subprocess
import time
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

ET = ZoneInfo("America/New_York")
TASKS = [(1, 0, "scrub-all.yml"), (3, 30, "big-run.yml"),
         (4, 45, "dad-general.yml"), (6, 0, "dad-outdoors.yml")]

def plan(now, cron):
    local = now.astimezone(ET)
    day = local.date()
    start = datetime.combine(day, datetime.min.time(), ET).replace(hour=1)
    if cron:
        expected = f"0 {start.astimezone(timezone.utc).hour} * * *"
        if cron != expected or local.hour >= 7:
            return []
    return [(start.replace(hour=h, minute=m), task) for h,m,task in TASKS]

def gh(*args):
    return subprocess.check_output(["gh", *args], text=True).strip()

def runs(task, ref):
    return json.loads(gh("run", "list", "--workflow", task, "--branch", ref,
                         "--limit", "100", "--json", "databaseId,status,event"))

def dispatch(task, ref):
    deadline = time.monotonic() + 3600
    while any(row["status"] != "completed" for _,_,parent in TASKS
              for row in runs(parent, ref)):
        if time.monotonic() >= deadline:
            raise RuntimeError("Existing parent workflow did not finish")
        time.sleep(30)
    before = {row["databaseId"] for row in runs(task, ref)}
    gh("workflow", "run", task, "--ref", ref)
    for _ in range(36):
        time.sleep(5)
        ids = {row["databaseId"] for row in runs(task, ref)
               if row["event"] == "workflow_dispatch"} - before
        if len(ids) > 1:
            raise RuntimeError("Ambiguous dispatch: multiple new runs")
        if ids:
            run_id = str(ids.pop())
            with open(os.environ["GITHUB_STEP_SUMMARY"], "a") as f:
                print(f"- {task}: run {run_id}", file=f)
            wait_for_run(run_id)
            return
    raise RuntimeError("Dispatched run not found")

def wait_for_run(run_id):
    deadline = time.monotonic() + 3600
    while time.monotonic() < deadline:
        for delay in (0, 5, 10, 20, 40, 60):
            time.sleep(delay)
            try:
                row = json.loads(gh("run", "view", run_id, "--json", "status,conclusion"))
                break
            except (subprocess.CalledProcessError, ValueError):
                continue
        else:
            raise RuntimeError(f"Run {run_id} status unverified")
        if row["status"] == "completed":
            if row["conclusion"] != "success":
                raise RuntimeError(f"Run {run_id}: {row['conclusion']}")
            return
        time.sleep(15)
    raise RuntimeError(f"Run {run_id} completion timed out")

def main():
    cron = os.environ.get("CRON", "")
    now = datetime.now(timezone.utc)
    if os.environ.get("MODE") == "scheduled" and not (1 <= now.astimezone(ET).hour < 3):
        raise RuntimeError("Scheduled start outside safe scrub window")
    failures = []
    for due, task in plan(now, cron):
        if cron or os.environ.get("MODE") == "scheduled":
            delay = (due.astimezone(timezone.utc) - datetime.now(timezone.utc)).total_seconds()
            if delay > 0:
                time.sleep(delay)
        try:
            dispatch(task, os.environ["REF"])
        except (RuntimeError, subprocess.CalledProcessError) as exc:
            if task == "scrub-all.yml":
                raise
            failures.append(f"{task}: {exc}")
            print(failures[-1], flush=True)
    if failures:
        raise RuntimeError("; ".join(failures))

if __name__ == "__main__":
    main()
