"""Backend tests using a temporary copy so imports cannot touch operational logs."""
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

def run():
    from src.whatsapp_client import WhatsAppClient
    from src.bridge_hub import BridgeHub
    from unittest.mock import patch
    client = WhatsAppClient()
    def keys(req):
        return client._build_dedupe_keys(group_name="Alpha", group_link="", client_name="A", expected_title="",
                                         text="Alert", media_sig="image", alert_id="1", stage_id="", request_id=req)
    first = keys("one")
    assert not client._check_and_reserve_send("send", first)
    assert client._check_and_reserve_send("send", keys("two"))["busy"]
    client._release_and_record_send("send", first, {"ok":False})
    assert not client._check_and_reserve_send("send", keys("two"))
    assert WhatsAppClient()._check_and_reserve_send("send", keys("three"))["duplicateBlocked"]
    hub = BridgeHub()
    assert not hub.enqueue_and_wait("whatsapp",{"action":"send"},timeout=0)["sendAttempted"]
    assert not hub.poll("p",False,True,wait_seconds=0)
    with patch("src.whatsapp_client.worker.submit",side_effect=TimeoutError) as worker:
        post=dict(group_name="Beta",text="Delayed",dry_run=False,alert_id="b")
        assert client.send(**post)["sendAttempted"]
        assert WhatsAppClient().send(**post)["duplicateBlocked"]
        assert client.send(group_name="Test",text="Dry",dry_run=True)["dry_run"]
        assert worker.call_count == 1
    print("Passed reservation, release, restart, unclaimed task, timeout, retry and simulation checks")

if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as folder:
        shutil.copytree(Path(__file__).resolve().parents[1]/"src",Path(folder)/"src",ignore=shutil.ignore_patterns("__pycache__"))
        shutil.copy(__file__,Path(folder)/"checks.py")
        subprocess.run([sys.executable,"-B","-c","import checks; checks.run()"],cwd=folder,check=True)
