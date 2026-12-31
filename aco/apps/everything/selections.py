"""Deliver a native open/locate gesture to a connected PAC window."""
import asyncio
import json

from aiohttp import web

def connect_selections(app, mounted_path):
    listeners = []

    async def selections(request):
        stream = web.StreamResponse(headers={
            "Content-Type": "text/event-stream",
            "Cache-Control": "no-store",
        })
        await stream.prepare(request)
        queue = asyncio.Queue(maxsize=16)
        view = (request.query.get("view"), queue)
        listeners.append(view)
        try:
            while True:
                try:
                    selection = await asyncio.wait_for(queue.get(), timeout=15)
                    await stream.write(b"data: " + selection + b"\n\n")
                except asyncio.TimeoutError:
                    await stream.write(b": keepalive\n\n")
        except ConnectionResetError:
            pass
        finally:
            listeners.remove(view)

    async def activate(request):
        if request.headers.get("X-PAC-Input") != "active-view":
            raise web.HTTPBadRequest()
        key = request.query.get("view")
        view = next((v for v in reversed(listeners) if key and v[0] == key), None)
        if view:
            listeners.remove(view)
            listeners.append(view)
        return web.Response(status=204)

    async def choose(request):
        # This route is called by the Wine helper on loopback, never proxied by nginx.
        body = await request.post()
        path, action = body.get("path"), body.get("action")
        try:
            item = mounted_path(path)
        except (ValueError, OSError, RuntimeError):
            raise web.HTTPBadRequest()
        if action not in ("open", "locate") or not listeners or listeners[-1][1].full():
            raise web.HTTPConflict()
        event = {"path": path, "action": action, "directory": item.is_dir()}
        listeners[-1][1].put_nowait(json.dumps(event).encode())
        return web.Response(status=204)

    app.router.add_get("/selections", selections)
    app.router.add_post("/selections", activate)
    app.router.add_post("/choose", choose)
