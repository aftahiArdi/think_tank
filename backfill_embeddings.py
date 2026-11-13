#!/usr/bin/env python3
"""Generate embeddings for every idea that lacks one.

Run once after deploying the search rework, then only if embeddings are ever
reset. Idempotent and resumable — re-running processes only rows still NULL.

    docker exec think_tank_api python backfill_embeddings.py

Expected runtime: a few minutes for ~2500 ideas on CPU.
"""

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import app as flask_app

BATCH_SIZE = 32


def main():
    conn = flask_app.get_conn()
    cursor = conn.cursor()

    cursor.execute(
        "SELECT COUNT(*) FROM ideas "
        "WHERE embedding IS NULL AND content IS NOT NULL AND TRIM(content) != ''"
    )
    remaining = cursor.fetchone()[0]
    if remaining == 0:
        print("Nothing to do — every idea already has an embedding.")
        conn.close()
        return 0

    print(f"Embedding {remaining} ideas in batches of {BATCH_SIZE}...")

    # Fail fast with a readable message rather than a stack trace per batch.
    # The ollama service sits behind `profiles: [ollama]` and may simply be down.
    try:
        flask_app._ollama_embed(["warmup"])
    except RuntimeError as e:
        print(f"ERROR: cannot reach the Ollama embedding service.\n  {e}", file=sys.stderr)
        print(
            "\nCheck that the container is running and the model is pulled:\n"
            "  docker compose --profile ollama up -d ollama\n"
            "  docker exec think_tank_ollama ollama pull nomic-embed-text",
            file=sys.stderr,
        )
        conn.close()
        return 1

    done = 0
    while True:
        cursor.execute(
            "SELECT id, content FROM ideas "
            "WHERE embedding IS NULL AND content IS NOT NULL AND TRIM(content) != '' "
            "ORDER BY id LIMIT ?",
            (BATCH_SIZE,),
        )
        rows = cursor.fetchall()
        if not rows:
            break

        ids = [r['id'] for r in rows]
        texts = [r['content'] for r in rows]
        try:
            vectors = flask_app._ollama_embed(texts)
        except RuntimeError as e:
            print(f"\nERROR on batch starting at id {ids[0]}: {e}", file=sys.stderr)
            print("Re-run to resume — completed rows are already saved.", file=sys.stderr)
            conn.commit()
            conn.close()
            return 1

        for idea_id, vector in zip(ids, vectors):
            cursor.execute(
                "UPDATE ideas SET embedding = ? WHERE id = ?",
                (flask_app._pack_embedding(vector), idea_id),
            )
        conn.commit()

        done += len(rows)
        print(f"  {done}/{remaining}", flush=True)

    conn.close()
    flask_app._invalidate_embedding_cache()
    print(f"Done — {done} ideas embedded.")
    return 0


if __name__ == '__main__':
    sys.exit(main())
