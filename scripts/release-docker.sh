#!/bin/sh
# Build and push multi-arch Hub Docker image (linux/amd64, linux/arm64, linux/arm/v7).
# Usage: ./scripts/release-docker.sh [dockerhub-user]
set -eu

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
cd "$ROOT"

USER_NS="${1:-thekingziga}"
VERSION=$(node -p "require('./package.json').version")

echo "Building & pushing $USER_NS/aptdeck:$VERSION (+ :latest)…"

if ! docker buildx inspect aptdeck-builder >/dev/null 2>&1; then
  docker buildx create --use --name aptdeck-builder
else
  docker buildx use aptdeck-builder
fi

docker buildx build --platform linux/amd64,linux/arm64,linux/arm/v7 \
  -t "$USER_NS/aptdeck:$VERSION" \
  -t "$USER_NS/aptdeck:latest" \
  --push .

echo "Published $USER_NS/aptdeck:$VERSION to Docker Hub!"
