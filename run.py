"""
Cautio Fleet Command — Entrypoint
Starts the local web UI server on http://127.0.0.1:8765
"""

import os
import sys

# Ensure project root is on sys.path
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from src.server import start_server

if __name__ == "__main__":
    start_server()
