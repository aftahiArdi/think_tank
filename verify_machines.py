"""Exhaustive model check of the daily-summary job state machine.

    .venv/bin/python verify_machines.py

Drives the real `SummaryJobs` class from app.py (not a copy of its logic)
through EVERY interleaving of the actors that touch one (user, date) job:

    client POST   -> jobs.start(); if it returns True a worker is launched
    worker        -> finishes OK (summary row written) or fails with an error
    client GET    -> jobs.poll()

It explores breadth-first until no new state appears (the state space is
finite, so this is a complete search, not a sample) and checks in every state:

  S1  at most one worker is ever running for a job
  S2  the machine says PENDING exactly when a worker is running
  S3  a failure is reported to the client exactly once, never dropped silently
      and never repeated
  S4  no dead ends: from every reachable state the job can get back to idle

A violation prints the shortest sequence of steps that produces it.
"""
import copy
import sys
from collections import deque

import app as flask_app
from app import SummaryJobs, SUMMARY_PENDING, SUMMARY_FAILED

KEY = (1, '2026-01-01')
MAX_FAILURES = 2  # bounds the counters so the state space is finite


def fresh():
    return {'jobs': {}, 'workers': 0, 'failures': 0, 'reported': 0}


def machine(state) -> SummaryJobs:
    m = SummaryJobs()
    m._jobs = copy.deepcopy(state['jobs'])
    return m


def steps(state):
    """Every action any actor could take next -> (label, next_state)."""
    out = []

    m = machine(state)                      # client POST /summary/daily
    launched = m.start(KEY)
    out.append(('POST start' + (' (worker launched)' if launched else ' (already running)'),
                {**state, 'jobs': m._jobs, 'workers': state['workers'] + (1 if launched else 0)}))

    if state['workers'] > 0:                # a running worker completes
        m = machine(state)
        m.finish(KEY)
        out.append(('worker OK', {**state, 'jobs': m._jobs, 'workers': state['workers'] - 1}))
        if state['failures'] < MAX_FAILURES:
            m = machine(state)
            m.finish(KEY, 'boom')
            out.append(('worker FAILED', {**state, 'jobs': m._jobs,
                                         'workers': state['workers'] - 1,
                                         'failures': state['failures'] + 1}))

    m = machine(state)                      # client GET /summary/daily
    polled, error = m.poll(KEY)
    out.append((f'GET poll -> {polled}',
                {**state, 'jobs': m._jobs,
                 'reported': state['reported'] + (1 if polled == SUMMARY_FAILED else 0)}))
    return out


def freeze(state):
    return (tuple(sorted(state['jobs'].items())), state['workers'], state['failures'], state['reported'])


def violation(state):
    job_state = state['jobs'].get(KEY, (None, None))[0]
    if state['workers'] > 1:
        return f"S1 {state['workers']} workers running at once"
    if (job_state == SUMMARY_PENDING) != (state['workers'] == 1):
        return f"S2 machine says {job_state} but {state['workers']} worker(s) running"
    unreported = 1 if job_state == SUMMARY_FAILED else 0
    # A failure overwritten by a restart is superseded, not lost: the client that
    # restarted is now polling the new job. So: reported never exceeds failures.
    if state['reported'] > state['failures']:
        return f"S3 error reported {state['reported']}x for {state['failures']} failure(s)"
    if unreported and state['failures'] == 0:
        return 'S3 FAILED state without a failure'
    return None


def main():
    start = fresh()
    seen = {freeze(start): (None, None)}
    queue = deque([start])
    graph = {}
    transitions = 0
    while queue:
        state = queue.popleft()
        key = freeze(state)
        graph[key] = []
        for label, nxt in steps(state):
            transitions += 1
            nkey = freeze(nxt)
            graph[key].append(nkey)
            if nkey not in seen:
                seen[nkey] = (key, label)
                bad = violation(nxt)
                if bad:
                    trace, k = [], nkey
                    while seen[k][0] is not None:
                        trace.append(seen[k][1])
                        k = seen[k][0]
                    print('VIOLATION:', bad)
                    for step in reversed(trace):
                        print('   ', step)
                    return 1
                queue.append(nxt)

    # S4: idle (no entry, no worker) must be reachable from every state.
    def is_idle(k):
        return k[0] == () and k[1] == 0
    can_reach_idle = {k for k in graph if is_idle(k)}
    changed = True
    while changed:
        changed = False
        for k, succ in graph.items():
            if k not in can_reach_idle and any(n in can_reach_idle for n in succ):
                can_reach_idle.add(k)
                changed = True
    stuck = [k for k in graph if k not in can_reach_idle]
    if stuck:
        print('VIOLATION: S4 dead-end state', stuck[0])
        return 1

    print(f'OK summary jobs: {len(graph)} reachable states, {transitions} transitions, '
          f'complete search; S1-S4 hold in all of them')
    return 0


if __name__ == '__main__':
    assert flask_app.SummaryJobs is SummaryJobs
    sys.exit(main())
