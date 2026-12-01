from __future__ import annotations

import asyncio
import json

import httpx
import pytest

from app.services import storage

BUCKET = "es-private"
FOLDER = "recipients/00000000-0000-0000-0000-000000000001"
PREFIX = f"{FOLDER}/"
NEIGHBOR_FILE = "recipients/00000000-0000-0000-0000-000000000002/voice/keep.m4a"


class FakeSupabase:
    def __init__(self, files: set[str]) -> None:
        self.files = files
        self.pages: list[tuple[str, int]] = []
        self.batches: list[list[str]] = []
        self.fail_second_batch = False
        self.keep_file: str | None = None

    def __call__(self, request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        if request.method == "POST":
            assert request.url.path == f"/storage/v1/object/list/{BUCKET}"
            assert body["sortBy"] == {"column": "name", "order": "asc"}
            folder, offset = body["prefix"], body["offset"]
            self.pages.append((folder, offset))
            children = {}
            for path in self.files:
                if path.startswith(f"{folder}/"):
                    name, slash, _ = path.removeprefix(f"{folder}/").partition("/")
                    children[name] = {"name": name, "id": None if slash else "object-id"}
            # Сервер может ограничить размер страницы независимо от запрошенного limit.
            limit = min(body["limit"], 400)
            return httpx.Response(
                200, json=[children[name] for name in sorted(children)[offset : offset + limit]]
            )

        assert request.method == "DELETE" and request.url.path == f"/storage/v1/object/{BUCKET}"
        batch = body["prefixes"]
        assert 0 < len(batch) <= 1000
        assert all(path.startswith(PREFIX) for path in batch)
        self.batches.append(batch)
        if self.fail_second_batch and len(self.batches) == 2:
            return httpx.Response(503)
        removed = set(batch) - {self.keep_file}
        self.files.difference_update(removed)
        return httpx.Response(200, json=[{"name": path} for path in removed])


async def test_delete_prefix_paginates_recursively_and_deletes_in_batches() -> None:
    files = {f"{PREFIX}relatives/relative-id/{i:04}.jpg" for i in range(1001)}
    files.add(f"{PREFIX}root.jpg")
    remote = FakeSupabase(files | {NEIGHBOR_FILE})
    async with httpx.AsyncClient(transport=httpx.MockTransport(remote)) as client:
        supabase = storage.SupabaseStorage("https://storage.example", "sb_secret_test", BUCKET, client)
        assert await supabase.delete_prefix(PREFIX) == len(files)
        assert await supabase.delete_prefix(PREFIX) == 0

    assert remote.files == {NEIGHBOR_FILE}
    assert remote.pages[:8] == [
        (FOLDER, 0),
        (FOLDER, 2),
        (f"{FOLDER}/relatives", 0),
        (f"{FOLDER}/relatives", 1),
        (f"{FOLDER}/relatives/relative-id", 0),
        (f"{FOLDER}/relatives/relative-id", 400),
        (f"{FOLDER}/relatives/relative-id", 800),
        (f"{FOLDER}/relatives/relative-id", 1001),
    ]
    assert [len(batch) for batch in remote.batches] == [1000, 2]
    assert set(remote.batches[0] + remote.batches[1]) == files


@pytest.mark.parametrize("failure", ["http", "incomplete"])
async def test_delete_prefix_can_retry_after_partial_deletion(
    monkeypatch: pytest.MonkeyPatch, failure: str
) -> None:
    monkeypatch.setattr(storage, "DELETE_BATCH", 1)
    first, second = f"{PREFIX}a.jpg", f"{PREFIX}b.jpg"
    remote = FakeSupabase({first, second})
    remote.fail_second_batch = failure == "http"
    remote.keep_file = second if failure == "incomplete" else None
    error = httpx.HTTPStatusError if failure == "http" else storage.StorageError
    async with httpx.AsyncClient(transport=httpx.MockTransport(remote)) as client:
        supabase = storage.SupabaseStorage("https://storage.example", "sb_secret_test", BUCKET, client)
        with pytest.raises(error):
            await supabase.delete_prefix(PREFIX)
        assert remote.files == {second}
        remote.keep_file = None
        assert await supabase.delete_prefix(PREFIX) == 1
        assert remote.files == set()


@pytest.mark.parametrize("key, bearer", [("sb_secret_test", None), ("legacy-jwt", "Bearer legacy-jwt")])
async def test_storage_credentials(key: str, bearer: str | None) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        assert request.headers["apikey"] == key
        assert request.headers.get("authorization") == bearer
        return httpx.Response(200, json=[])

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        supabase = storage.SupabaseStorage("https://storage.example", key, BUCKET, client)
        assert await supabase.delete_prefix(PREFIX) == 0


async def test_delete_prefix_has_operation_deadline(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(storage, "DELETE_TIMEOUT_S", 0.01)

    async def handler(request: httpx.Request) -> httpx.Response:
        await asyncio.Event().wait()
        raise AssertionError("Storage operation should time out")

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        supabase = storage.SupabaseStorage("https://storage.example", "sb_secret_test", BUCKET, client)
        with pytest.raises(TimeoutError):
            await supabase.delete_prefix(PREFIX)


@pytest.mark.parametrize(
    "body",
    [{"error": "unavailable"}, [{"name": "unknown.jpg"}], [{"name": "../other.jpg", "id": "id"}]],
)
async def test_delete_prefix_rejects_invalid_listing(body: object) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        assert request.method == "POST"
        return httpx.Response(200, json=body)

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        supabase = storage.SupabaseStorage("https://storage.example", "sb_secret_test", BUCKET, client)
        with pytest.raises(storage.StorageError):
            await supabase.delete_prefix(PREFIX)


async def test_only_local_storage_without_credentials_can_skip_deletion() -> None:
    standalone = storage.create_storage("", "", BUCKET, allow_unconfigured=True)
    assert await standalone.delete_prefix(PREFIX) == 0

    for url, key, bucket, allow in (
        ("", "", BUCKET, False),
        ("https://storage.example", "", BUCKET, True),
        ("", "sb_secret_test", BUCKET, True),
        ("https://storage.example", "sb_secret_test", "", True),
    ):
        unconfigured = storage.create_storage(url, key, bucket, allow_unconfigured=allow)
        with pytest.raises(storage.StorageError):
            await unconfigured.delete_prefix(PREFIX)


SIGNED = "/object/sign/es-private/recipients/r/a.jpg?token=t"


async def test_upload_sign_and_delete_objects() -> None:
    seen: list[tuple[str, str, dict[str, str], bytes]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append((request.method, request.url.path, dict(request.headers), request.content))
        if request.url.path.endswith("/object/sign/es-private"):
            body = json.loads(request.content)
            assert body["expiresIn"] == storage.SIGNED_URL_TTL_S
            return httpx.Response(
                200,
                json=[
                    {"path": "recipients/r/a.jpg", "signedURL": SIGNED},
                    {"path": "recipients/r/gone.m4a", "signedURL": None, "error": "Object not found"},
                ],
            )
        return httpx.Response(200, json={})

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        s = storage.SupabaseStorage("https://x.supabase.co", "sb_secret_k", "es-private", client)
        await s.upload("recipients/r/a.jpg", b"jpeg", "image/jpeg")
        urls = await s.signed_urls(["recipients/r/a.jpg", "recipients/r/gone.m4a"])
        await s.delete(["recipients/r/a.jpg"])
        await s.delete([])

    assert urls == {"recipients/r/a.jpg": f"https://x.supabase.co/storage/v1{SIGNED}"}
    method, path, headers, content = seen[0]
    assert (method, path, content) == ("POST", "/storage/v1/object/es-private/recipients/r/a.jpg", b"jpeg")
    assert headers["content-type"] == "image/jpeg" and headers["x-upsert"] == "true"
    assert headers["apikey"] == "sb_secret_k" and "authorization" not in headers
    assert seen[2][:2] == ("DELETE", "/storage/v1/object/es-private")
    assert json.loads(seen[2][3]) == {"prefixes": ["recipients/r/a.jpg"]}
    assert len(seen) == 3  # пустое удаление — без запроса


async def test_storage_errors_and_unconfigured() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(500)

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        s = storage.SupabaseStorage("https://x.supabase.co", "sb_secret_k", "es-private", client)
        with pytest.raises(storage.StorageError):
            await s.upload("recipients/r/a.jpg", b"x", "image/jpeg")
        with pytest.raises(storage.StorageError):
            await s.delete(["recipients/r/a.jpg"])
        assert await s.signed_urls(["recipients/r/a.jpg"]) == {}

    unconfigured = storage.create_storage("", "", "es-private")
    with pytest.raises(storage.StorageError):
        await unconfigured.upload("recipients/r/a.jpg", b"x", "image/jpeg")
    assert await unconfigured.signed_urls(["recipients/r/a.jpg"]) == {}


async def test_signed_urls_accept_partial_results_across_batches(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(storage, "SIGN_BATCH", 2)
    requested: list[list[str]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        paths = json.loads(request.content)["paths"]
        requested.append(paths)
        if len(requested) == 1:
            return httpx.Response(200, json=None, content=b"null")
        return httpx.Response(
            200,
            json=[
                {"path": [], "signedURL": SIGNED},
                {"path": "recipients/r/c.jpg", "signedURL": SIGNED.replace("a.jpg", "c.jpg")},
                {"path": "recipients/r/d.jpg", "signedURL": 42},
                {"path": "recipients/r/e.jpg", "signedURL": SIGNED},
            ],
        )

    a, b, c, d = (f"recipients/r/{letter}.jpg" for letter in "abcd")
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        s = storage.SupabaseStorage("https://x.supabase.co", "sb_secret_k", BUCKET, client)
        urls = await s.signed_urls([a, b, a, c, d])
    assert requested == [[a, b], [c, d]]
    assert urls == {c: f"https://x.supabase.co/storage/v1{SIGNED.replace('a.jpg', 'c.jpg')}"}
