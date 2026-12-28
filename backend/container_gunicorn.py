"""Serve the Docker bridge and local health check without a wildcard listener."""

import socket

bind = ["127.0.0.1:8080"]
address = socket.gethostbyname(socket.gethostname())
if address != "127.0.0.1":
    bind.append(f"{address}:8080")
