"""WhatsApp delivery safeguards with simulated transports and an in-memory outbox."""

import threading
import unittest
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import patch

from src import whatsapp_client as wa


class WhatsAppDeliveryTests(unittest.TestCase):
    def setUp(self):
        self.client = wa.WhatsAppClient()
        self.hub = self.replace(wa, "bridge_hub")
        self.hub.peer_status.return_value = {"connected": True}
        self.dispatch = self.hub.enqueue_and_wait
        self.dispatch.return_value = {"ok": True, "verified": True}
        self.worker = self.replace(wa, "worker")
        self.outbox = self.replace(wa.ConfigStore, "append_outbox")
        self.replace(wa, "log")

    def replace(self, obj, name):
        mock = patch.object(obj, name)
        self.addCleanup(mock.stop)
        return mock.start()

    def send(self, request_id, **kwargs):
        return self.client.send(
            group_name="Test group", client_name="Test fleet", request_id=request_id,
            text=kwargs.pop("text", "Fleet update"), dry_run=kwargs.pop("dry_run", False),
            **kwargs,
        )

    def test_lost_reply_requires_explicit_retry_and_blocks_recapture_when_confirmed(self):
        self.dispatch.side_effect = [TimeoutError("Lost reply"), {"ok": True, "verified": True}]
        first = self.send("first", summary_id="hour-14")
        self.assertFalse(first["ok"])
        self.assertTrue(first["sendAttempted"])
        for request, retry in (("next", ""), ("next", "wrong"), ("first", "first")):
            result = self.send(request, retry_of=retry, summary_id="hour-14", text="Recaptured")
            self.assertFalse(result["ok"])
            self.assertEqual(result["request_id"], "first")
        self.assertEqual(self.dispatch.call_count, 1)
        self.worker.submit.assert_not_called()
        self.outbox.assert_not_called()

        result = self.send("retry", summary_id="hour-14", retry_of="first", wa_scope="shift-A")
        self.assertTrue(result["verified"])
        self.assertEqual(self.dispatch.call_args.args[1]["retry_of"], "first")
        duplicate = self.send("again", summary_id="hour-14", text="New timestamp", retry_of="retry")
        self.assertTrue(duplicate["duplicateBlocked"])
        self.assertEqual(self.dispatch.call_count, 2)
        self.outbox.assert_called_once()
        record = self.outbox.call_args.args[0]
        self.assertFalse(record["dry_run"])
        self.assertEqual((record["request_id"], record["wa_scope"]), ("retry", "shift-A"))

    def test_ambiguous_bridge_responses_never_count_as_sent(self):
        for i, response in enumerate((None, {"ok": True}, {"ok": True, "verified": False},
                                      {"ok": True, "verified": True, "receipt_skipped": True},
                                      {"ok": False, "error": "Chrome whatsapp bridge timed out"},
                                      {"ok": False, "error": "Empty bridge reply"})):
            with self.subTest(response=response):
                self.dispatch.return_value = response
                result = self.send(f"req-{i}", alert_id=f"alert-{i}")
                self.assertFalse(result["ok"])
                self.assertTrue(result["sendAttempted"])
                self.assertTrue(self.send(f"next-{i}", alert_id=f"alert-{i}")["sendAttempted"])
                self.assertEqual(self.dispatch.call_count, i + 1)
        self.outbox.assert_not_called()
        self.worker.submit.assert_not_called()

    def test_worker_also_requires_a_verified_send(self):
        self.hub.peer_status.return_value = {"connected": False}
        self.worker.submit.return_value = {"ok": True}
        self.assertTrue(self.send("a", alert_id="A")["sendAttempted"])
        self.assertFalse(self.send("b", alert_id="A")["ok"])
        self.worker.submit.assert_called_once()
        self.dispatch.assert_not_called()
        self.outbox.assert_not_called()

    def test_dry_run_and_stage_do_not_consume_live_alert(self):
        result = self.send("dry", alert_id="A", dry_run=True)
        self.assertTrue(result["dry_run"])
        self.assertTrue(self.outbox.call_args.args[0]["dry_run"])
        self.hub.peer_status.assert_not_called()
        self.worker.submit.assert_not_called()
        self.outbox.reset_mock()
        self.dispatch.side_effect = [{"ok": True, "staged": True, "stage_id": "stage-A"},
                                     {"ok": True, "verified": True}, {"ok": True, "verified": True}]
        stage = self.send("preview", action="stage", alert_id="A")
        self.assertTrue(stage["staged"])
        self.outbox.assert_not_called()
        confirm = {"action": "confirm", "stage_id": stage["stage_id"], "alert_id": "A"}
        self.assertTrue(self.send("confirm", **confirm)["verified"])
        self.assertTrue(self.send("confirm-again", **confirm)["duplicateBlocked"])
        self.assertTrue(self.send("repeat", alert_id="A", text="Changed")["duplicateBlocked"])
        self.assertTrue(self.send("different", alert_id="B")["verified"])
        self.assertEqual(self.dispatch.call_count, 3)
        self.assertEqual(self.outbox.call_count, 2)

    def test_missing_or_unreadable_attachment_does_not_send_caption_only(self):
        paths = self.replace(wa, "_resolve_local_paths")
        encode = self.replace(self.client, "_encode_data_urls")
        encode.return_value = []
        for resolved in ([], ["example.jpg"]):
            paths.return_value = resolved
            result = self.send("image", image_urls=["example.jpg"])
            self.assertFalse(result["ok"])
            self.assertFalse(result.get("sendAttempted"))
        self.dispatch.assert_not_called()
        self.outbox.assert_not_called()
        encode.return_value = ["data:image/jpeg;base64,AA=="]
        self.assertTrue(self.send("image", image_urls=["example.jpg"])["verified"])
        self.dispatch.assert_called_once()

    def test_inline_snapshot_passes_to_bridge_and_bad_data_blocks_entire_post(self):
        snapshot = "data:image/png;base64,iVBORw0KGgo="
        invalid = "data:image/png;base64,bad*"
        self.assertFalse(self.send("bad", image_urls=[snapshot, invalid])["ok"])
        self.dispatch.assert_not_called()
        self.assertTrue(self.send("good", image_urls=[snapshot])["verified"])
        self.assertEqual(self.dispatch.call_args.args[1]["images"], [snapshot])

    def test_overlapping_sends_do_not_compete_for_the_active_chat(self):
        started, release = threading.Event(), threading.Event()

        def paused_dispatch(*args, **kwargs):
            started.set()
            if not release.wait(5):
                raise TimeoutError("Test dispatch never released")
            return {"ok": True, "verified": True}

        self.dispatch.side_effect = paused_dispatch
        with ThreadPoolExecutor(max_workers=1) as executor:
            first = executor.submit(self.send, "first", alert_id="A")
            try:
                self.assertTrue(started.wait(5))
                self.assertTrue(self.send("second", alert_id="B")["busy"])
                self.dispatch.assert_called_once()
                self.outbox.assert_not_called()
            finally:
                release.set()
            self.assertTrue(first.result(timeout=5)["verified"])
        self.assertTrue(self.send("second", alert_id="B")["verified"])
        self.assertEqual(self.outbox.call_count, 2)

    def test_completed_click_counts_once_without_waiting_for_receipt(self):
        self.dispatch.return_value = {"ok": True, "dispatched": True, "verified": False, "request_id": "click"}
        result = self.send("click", alert_id="A")
        self.assertTrue(result["ok"])
        self.assertFalse(result["verified"])
        self.assertTrue(self.send("again", alert_id="A")["duplicateBlocked"])
        self.dispatch.assert_called_once()
        self.outbox.assert_called_once()
        self.assertIn("Submitted", self.outbox.call_args.args[0]["result"])
