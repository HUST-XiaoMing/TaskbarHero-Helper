"""One bounded GET to a fixed public Steam Market endpoint via system proxy discovery."""

import base64
import json
import sys
import urllib.error
import urllib.parse
import urllib.request


MAX_BODY = 1024 * 1024


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, request, fp, code, msg, headers, new_url):
        return None


def validate_request(payload):
    url = payload.get("url")
    if not isinstance(url, str) or len(url) > 4096 or any(ord(c) < 32 or ord(c) == 127 for c in url):
        raise ValueError("Invalid URL")
    parsed = urllib.parse.urlsplit(url)
    if (parsed.scheme != "https" or parsed.hostname != "steamcommunity.com" or parsed.username is not None
            or parsed.password is not None or parsed.port not in (None, 443) or parsed.fragment
            or parsed.path not in ("/market/priceoverview/", "/market/search/render/")):
        raise ValueError("Unsupported endpoint")
    query = urllib.parse.parse_qs(parsed.query, keep_blank_values=True, strict_parsing=True)
    if parsed.path == "/market/priceoverview/":
        expected = {"appid": "3678970", "currency": "23"}
        name_key = "market_hash_name"
    else:
        expected = {"appid": "3678970", "start": "0", "count": "10", "norender": "1",
                    "search_descriptions": "0", "sort_column": "default", "sort_dir": "desc", "l": "schinese"}
        name_key = "query"
    name = query.get(name_key, [])
    if (len(name) != 1 or not 1 <= len(name[0]) <= 200 or any(ord(c) < 32 or ord(c) == 127 for c in name[0])
            or set(query) != set(expected) | {name_key}
            or any(query.get(key) != [value] for key, value in expected.items())):
        raise ValueError("Unsupported query")
    timeout = payload.get("timeoutMs")
    if isinstance(timeout, bool) or not isinstance(timeout, (int, float)) or not 0 < timeout <= 30000:
        raise ValueError("Invalid timeout")
    return url, timeout / 1000


def request_market(payload):
    url, timeout = validate_request(payload)
    # No cookie jar, account session, authentication handler or caller-supplied headers.
    # ProxyHandler follows environment proxies, then Windows static Internet Settings.
    opener = urllib.request.build_opener(urllib.request.ProxyHandler(), NoRedirect())
    request = urllib.request.Request(url, method="GET", headers={
        "Accept": "application/json", "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.7",
        "User-Agent": "TaskbarHero-Helper/MarketReader"})
    try:
        response = opener.open(request, timeout=timeout)
    except urllib.error.HTTPError as error:
        response = error  # Preserve status and Retry-After, especially the global 429 backoff.
    with response:
        status = response.status
        headers = {key: response.headers[key] for key in ("content-length", "content-type", "retry-after")
                   if response.headers.get(key) is not None}
        if 200 <= status < 300:
            length = headers.get("content-length")
            if length is not None and int(length) > MAX_BODY:
                raise ValueError("Response too large")
            body = response.read(MAX_BODY + 1)
            if len(body) > MAX_BODY:
                raise ValueError("Response too large")
            body.decode("utf-8")
        else:
            body = b""  # Do not consume redirect/challenge/error bodies or follow their destinations.
        return {"status": status, "headers": headers, "bodyBase64": base64.b64encode(body).decode("ascii")}


def main():
    try:
        raw = sys.stdin.buffer.read(8193)
        if len(raw) > 8192:
            raise ValueError("Request too large")
        payload = json.loads(raw)
        result = request_market(payload)
    except Exception:
        # Never print proxy addresses, proxy credentials, environment values or raw network errors.
        result = {"error": "public-market-transport-unavailable"}
    print(json.dumps(result, ensure_ascii=True, separators=(",", ":")))


if __name__ == "__main__":
    main()
