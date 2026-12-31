#!/usr/bin/env python3
"""Rebuild docker-save on stdout. Only cache ranges referenced more than once."""

import hashlib
import json
from pathlib import Path
import sys
import tempfile


def restore(recipe, src, output):
    total = recipe["size"]
    if not 0 < total <= 12 * 1024**3:
        raise ValueError("invalid bundle size")
    digest = hashlib.sha256()

    def emit(stream, count, save=None):
        while count:
            data = stream.read(min(count, 1024 * 1024))
            if not data:
                raise ValueError("truncated bundle")
            if save:
                save.write(data)
            digest.update(data)
            output.write(data)
            count -= len(data)

    # Use the private working directory on disk. Never buffer a whole layer
    # in memory or store a second copy of the complete Docker archive.
    with tempfile.TemporaryFile(dir=".") as cache:
        cursor = 0
        cached = {}
        for start, first, size in recipe["ranges"]:
            if not (cursor <= start and 0 < size <= total - start):
                raise ValueError("bad payload range")
            emit(src, start - cursor)
            if start == first:
                cached[start] = (cache.seek(0, 2), size)
                emit(src, size, cache)
            else:
                if first not in cached:
                    raise ValueError("missing previous payload")
                offset, length = cached[first]
                if size != length:
                    raise ValueError("bad copy length")
                cache.seek(offset)
                emit(cache, size)
            cursor = start + size
        emit(src, total - cursor)
    if src.read(1) or digest.hexdigest() != recipe["sha256"]:
        raise ValueError("restored archive mismatch")


if __name__ == "__main__":
    restore(json.loads(Path(sys.argv[1]).read_bytes()), sys.stdin.buffer, sys.stdout.buffer)
