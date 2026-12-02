#!/bin/bash
set -e

cd /home/ardi/Projects/think_tank

echo "Building images..."
docker compose build --no-cache

echo "Restarting containers..."
docker compose up -d --force-recreate

echo "Done. Status:"
docker compose ps
