import base64
import importlib.util
import io
from email.message import Message
from pathlib import Path
import unittest
from unittest.mock import patch
import urllib.error
import urllib.request


spec = importlib.util.spec_from_file_location("steam_transport", Path(__file__).parents[1] / "tools" / "steam_market_transport.py")
transport = importlib.util.module_from_spec(spec)
spec.loader.exec_module(transport)
URL = "https://steamcommunity.com/market/priceoverview/?appid=3678970&currency=23&market_hash_name=Contaminated+Soulstone+-+Torment"


class Response(io.BytesIO):
    def __init__(self, body=b'{}', status=200, headers=None):
        super().__init__(body)
        self.status = status
        self.headers = Message()
        for key, value in (headers or {}).items():
            self.headers[key] = value


class TransportTests(unittest.TestCase):
    def test_proxy_discovery_fixed_headers_and_bounded_body(self):
        with patch.object(urllib.request, "build_opener") as factory:
            factory.return_value.open.return_value = Response(b'{"success":true}', headers={"Set-Cookie": "secret"})
            result = transport.request_market({"url": URL, "timeoutMs": 1234})
            handlers = factory.call_args.args
            self.assertTrue(any(isinstance(h, urllib.request.ProxyHandler) for h in handlers))
            self.assertTrue(any(isinstance(h, transport.NoRedirect) for h in handlers))
            request = factory.return_value.open.call_args.args[0]
            self.assertEqual(request.get_method(), "GET")
            self.assertIsNone(request.get_header("Cookie"))
            self.assertIsNone(request.get_header("Authorization"))
            self.assertEqual(factory.return_value.open.call_args.kwargs["timeout"], 1.234)
            self.assertNotIn("set-cookie", result["headers"])
            self.assertEqual(base64.b64decode(result["bodyBase64"]), b'{"success":true}')

    def test_redirect_is_not_followed_and_429_preserves_retry_after(self):
        self.assertIsNone(transport.NoRedirect().redirect_request(None, None, 302, "Found", {}, "https://example.com"))
        for status in (302, 429):
            headers = Message()
            headers["Retry-After"] = "120"
            error = urllib.error.HTTPError(URL, status, "status", headers, io.BytesIO(b"must not read"))
            with patch.object(urllib.request, "build_opener") as factory:
                factory.return_value.open.side_effect = error
                result = transport.request_market({"url": URL, "timeoutMs": 1000})
                self.assertEqual(result["status"], status)
                self.assertEqual(result["headers"]["retry-after"], "120")
                self.assertEqual(result["bodyBase64"], "")
                self.assertEqual(factory.return_value.open.call_count, 1)

    def test_security_validation_precedes_network(self):
        bad = [URL.replace("steamcommunity.com", "example.com"), URL.replace("https:", "http:"),
               URL.replace("3678970", "730"), URL.replace("currency=23", "currency=1"), URL + "&appid=3678970",
               URL + "&extra=x", URL + "#fragment", URL.replace("https://", "https://u:p@"),
               URL.replace("/market/priceoverview/", "/market/buylisting/")]
        with patch.object(urllib.request, "build_opener") as factory:
            for url in bad:
                with self.assertRaises(ValueError):
                    transport.request_market({"url": url, "timeoutMs": 1000})
            for timeout in (0, 30001, True, float("nan")):
                with self.assertRaises(ValueError):
                    transport.request_market({"url": URL, "timeoutMs": timeout})
            factory.assert_not_called()

    def test_response_limit_handles_both_declared_and_streamed_size(self):
        for response in (Response(headers={"Content-Length": str(transport.MAX_BODY + 1)}),
                         Response(b"x" * (transport.MAX_BODY + 1))):
            with patch.object(urllib.request, "build_opener") as factory:
                factory.return_value.open.return_value = response
                with self.assertRaises(ValueError):
                    transport.request_market({"url": URL, "timeoutMs": 1000})


if __name__ == "__main__":
    unittest.main()
