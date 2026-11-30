"""
Cautio Fleet Automation — Logger
Structured logging with file + console output
"""

import logging
import os
from datetime import datetime


def setup_logger(name="cautio", log_dir="./logs"):
    os.makedirs(log_dir, exist_ok=True)
    
    timestamp = datetime.now().strftime("%Y%m%d_%H%M%S")
    log_file = os.path.join(log_dir, f"run_{timestamp}.log")
    
    logger = logging.getLogger(name)
    logger.setLevel(logging.DEBUG)
    
    # Console handler — INFO and above
    ch = logging.StreamHandler()
    ch.setLevel(logging.INFO)
    console_fmt = logging.Formatter(
        "\033[90m%(asctime)s\033[0m %(levelname)s  %(message)s",
        datefmt="%H:%M:%S"
    )
    ch.setFormatter(console_fmt)
    
    # File handler — everything
    fh = logging.FileHandler(log_file, encoding="utf-8")
    fh.setLevel(logging.DEBUG)
    file_fmt = logging.Formatter(
        "%(asctime)s [%(levelname)s] %(name)s: %(message)s"
    )
    fh.setFormatter(file_fmt)
    
    logger.addHandler(ch)
    logger.addHandler(fh)
    
    logger.info(f"📝 Log file: {log_file}")
    return logger


log = setup_logger()
