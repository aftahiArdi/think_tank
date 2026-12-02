#!/bin/bash
set -e

echo "=== Think Tank setup ==="

# .env
if [ ! -f .env ]; then
  cp .env.example .env
  SECRET=$(openssl rand -hex 32)
  sed -i "s/^COOKIE_SECRET=$/COOKIE_SECRET=$SECRET/" .env
  sed -i "s/^INTERNAL_API_KEY=$/INTERNAL_API_KEY=$(openssl rand -hex 32)/" .env
  echo "✓ Created .env (secrets generated; add mail settings if needed)"
else
  echo "  .env already exists, skipping"
fi

# DB + uploads
touch notes.db
mkdir -p uploads
echo "✓ notes.db and uploads/ ready"

# Build + start
echo "Building and starting containers..."
docker compose up -d --build
echo "✓ Containers running"

# Create users
echo ""
echo "Now create your users:"
docker exec -it think_tank_api python create_users.py

echo ""
echo "=== Done ==="
echo "App:  http://localhost:3004"
echo "API:  http://localhost:6000"
