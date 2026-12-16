"""Entry point for the packaged engine (PyInstaller builds SXEngine.exe from this file)."""
import multiprocessing

from sx_engine.__main__ import main

if __name__ == "__main__":
    multiprocessing.freeze_support()
    main()
