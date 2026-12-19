"""SQLite persistence for ArcWatcher."""
from __future__ import annotations

import json
import sqlite3
import uuid
from contextlib import contextmanager
from datetime import datetime, timezone
from typing import Any, Iterator

from .config import DB_PATH, DEFAULT_CALIBRATION, ensure_dirs
from .calibration import normalize_calibration


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


@contextmanager
def connect() -> Iterator[sqlite3.Connection]:
    conn = sqlite3.connect(str(DB_PATH), timeout=30.0, isolation_level=None)
    conn.row_factory = sqlite3.Row
    try:
        conn.execute("PRAGMA foreign_keys = ON")
        conn.execute("PRAGMA busy_timeout = 30000")
        yield conn
    finally:
        conn.close()


def _json(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def _loads(value: str | None, default: Any = None) -> Any:
    if value is None or value == "":
        return default
    try:
        return json.loads(value)
    except (TypeError, ValueError):
        return default


def init_db() -> None:
    ensure_dirs()
    with connect() as conn:
        conn.execute("PRAGMA journal_mode = WAL")
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS calibrations (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                data TEXT NOT NULL,
                is_default INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS calibration_media (
                id TEXT PRIMARY KEY,
                filename TEXT NOT NULL,
                path TEXT NOT NULL,
                kind TEXT NOT NULL,
                width INTEGER NOT NULL DEFAULT 0,
                height INTEGER NOT NULL DEFAULT 0,
                frame_count INTEGER NOT NULL DEFAULT 0,
                fps REAL NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS videos (
                id TEXT PRIMARY KEY,
                filename TEXT NOT NULL,
                source_path TEXT NOT NULL,
                proxy_path TEXT,
                thumbnail_path TEXT,
                width INTEGER NOT NULL DEFAULT 0,
                height INTEGER NOT NULL DEFAULT 0,
                container_fps REAL NOT NULL DEFAULT 0,
                frame_count INTEGER NOT NULL DEFAULT 0,
                duration REAL NOT NULL DEFAULT 0,
                file_size INTEGER NOT NULL DEFAULT 0,
                rpm REAL NOT NULL DEFAULT 0,
                ball_type TEXT NOT NULL DEFAULT 'blue',
                effective_fps REAL NOT NULL DEFAULT 120,
                process_trajectory INTEGER NOT NULL DEFAULT 1,
                process_rotation INTEGER NOT NULL DEFAULT 1,
                blurry INTEGER NOT NULL DEFAULT 0,
                selected INTEGER NOT NULL DEFAULT 1,
                calibration_id INTEGER,
                proxy_status TEXT NOT NULL DEFAULT 'pending',
                proxy_error TEXT,
                source_kind TEXT NOT NULL DEFAULT 'upload',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS batches (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                calibration_id INTEGER,
                calibration_snapshot TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'queued',
                progress REAL NOT NULL DEFAULT 0,
                stage TEXT,
                message TEXT,
                error TEXT,
                video_count INTEGER NOT NULL DEFAULT 0,
                ball_count INTEGER NOT NULL DEFAULT 0,
                summary TEXT,
                created_at TEXT NOT NULL,
                started_at TEXT,
                finished_at TEXT
            );
            CREATE TABLE IF NOT EXISTS shots (
                id TEXT PRIMARY KEY,
                batch_id TEXT NOT NULL,
                video_id TEXT,
                shot_index INTEGER NOT NULL DEFAULT 0,
                video_name TEXT NOT NULL,
                settings TEXT NOT NULL,
                width INTEGER NOT NULL DEFAULT 0,
                height INTEGER NOT NULL DEFAULT 0,
                frame_count INTEGER NOT NULL DEFAULT 0,
                container_fps REAL NOT NULL DEFAULT 0,
                status TEXT NOT NULL DEFAULT 'queued',
                progress REAL NOT NULL DEFAULT 0,
                stage TEXT,
                error TEXT,
                tracks TEXT,
                rotation TEXT,
                processing_meta TEXT,
                created_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_shots_batch ON shots(batch_id);
            CREATE INDEX IF NOT EXISTS idx_shots_video ON shots(video_id);
            """
        )
        row = conn.execute("SELECT id FROM calibrations LIMIT 1").fetchone()
        if row is None:
            ts = now_iso()
            conn.execute(
                "INSERT INTO calibrations (name, data, is_default, created_at, updated_at) VALUES (?,?,?,?,?)",
                (DEFAULT_CALIBRATION["name"], _json(normalize_calibration(DEFAULT_CALIBRATION)), 1, ts, ts),
            )


# ---------------------------------------------------------------------------
# Calibrations
# ---------------------------------------------------------------------------
def calibration_from_row(row: sqlite3.Row) -> dict:
    return {
        "id": row["id"],
        "name": row["name"],
        "data": _loads(row["data"], {}),
        "is_default": bool(row["is_default"]),
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }


def list_calibrations() -> list[dict]:
    with connect() as conn:
        rows = conn.execute("SELECT * FROM calibrations ORDER BY id").fetchall()
    return [calibration_from_row(r) for r in rows]


def get_calibration(cid: int | None) -> dict | None:
    with connect() as conn:
        if cid is None:
            row = conn.execute("SELECT * FROM calibrations ORDER BY is_default DESC, id LIMIT 1").fetchone()
        else:
            row = conn.execute("SELECT * FROM calibrations WHERE id=?", (cid,)).fetchone()
    return calibration_from_row(row) if row else None


def get_default_calibration() -> dict:
    cal = get_calibration(None)
    if cal is None:
        raise RuntimeError("No calibration profile exists")
    return cal


def create_calibration(name: str, data: dict) -> dict:
    data = normalize_calibration({**data, "name": name})
    ts = now_iso()
    with connect() as conn:
        cur = conn.execute(
            "INSERT INTO calibrations (name, data, is_default, created_at, updated_at) VALUES (?,?,?,?,?)",
            (name, _json(data), 0, ts, ts),
        )
        cid = int(cur.lastrowid)
    return get_calibration(cid)  # type: ignore[return-value]


def update_calibration(cid: int, *, name: str | None = None, data: dict | None = None,
                       is_default: bool | None = None) -> dict | None:
    current = get_calibration(cid)
    if current is None:
        return None
    new_data = normalize_calibration(data if data is not None else current["data"])
    new_name = name if name is not None else current["name"]
    new_data["name"] = new_name
    ts = now_iso()
    with connect() as conn:
        if is_default:
            conn.execute("UPDATE calibrations SET is_default=0")
        conn.execute(
            "UPDATE calibrations SET name=?, data=?, is_default=?, updated_at=? WHERE id=?",
            (new_name, _json(new_data), 1 if (is_default if is_default is not None else current["is_default"]) else 0, ts, cid),
        )
    return get_calibration(cid)


def delete_calibration(cid: int) -> bool:
    with connect() as conn:
        row = conn.execute("SELECT is_default FROM calibrations WHERE id=?", (cid,)).fetchone()
        if row is None or row["is_default"]:
            return False
        conn.execute("DELETE FROM calibrations WHERE id=?", (cid,))
        return True


# ---------------------------------------------------------------------------
# Videos
# ---------------------------------------------------------------------------
VIDEO_BOOL_FIELDS = {"process_trajectory", "process_rotation", "blurry", "selected"}


def video_from_row(row: sqlite3.Row) -> dict:
    d = dict(row)
    for k in VIDEO_BOOL_FIELDS:
        d[k] = bool(d.get(k))
    return d


def list_videos() -> list[dict]:
    with connect() as conn:
        rows = conn.execute("SELECT * FROM videos ORDER BY created_at, filename").fetchall()
    return [video_from_row(r) for r in rows]


def get_video(vid: str) -> dict | None:
    with connect() as conn:
        row = conn.execute("SELECT * FROM videos WHERE id=?", (vid,)).fetchone()
    return video_from_row(row) if row else None


def insert_video(data: dict) -> dict:
    ts = now_iso()
    vid = data.get("id") or uuid.uuid4().hex
    cols = [
        "id", "filename", "source_path", "proxy_path", "thumbnail_path", "width", "height",
        "container_fps", "frame_count", "duration", "file_size", "rpm", "ball_type",
        "effective_fps", "process_trajectory", "process_rotation", "blurry", "selected",
        "calibration_id", "proxy_status", "proxy_error", "source_kind", "created_at", "updated_at",
    ]
    values = [
        vid, data["filename"], data["source_path"], data.get("proxy_path"), data.get("thumbnail_path"),
        int(data.get("width") or 0), int(data.get("height") or 0), float(data.get("container_fps") or 0),
        int(data.get("frame_count") or 0), float(data.get("duration") or 0), int(data.get("file_size") or 0),
        float(data.get("rpm") or 0), data.get("ball_type") or "blue", float(data.get("effective_fps") or 120),
        1 if data.get("process_trajectory", True) else 0, 1 if data.get("process_rotation", True) else 0,
        1 if data.get("blurry", False) else 0, 1 if data.get("selected", True) else 0,
        data.get("calibration_id"), data.get("proxy_status") or "pending", data.get("proxy_error"),
        data.get("source_kind") or "upload", data.get("created_at") or ts, ts,
    ]
    with connect() as conn:
        conn.execute(f"INSERT INTO videos ({','.join(cols)}) VALUES ({','.join('?' for _ in cols)})", values)
    return get_video(vid)  # type: ignore[return-value]


def update_video(vid: str, changes: dict) -> dict | None:
    if not changes:
        return get_video(vid)
    allowed = {
        "filename", "proxy_path", "thumbnail_path", "width", "height", "container_fps", "frame_count",
        "duration", "file_size", "rpm", "ball_type", "effective_fps", "process_trajectory",
        "process_rotation", "blurry", "selected", "calibration_id", "proxy_status", "proxy_error",
    }
    sets, vals = [], []
    for k, v in changes.items():
        if k not in allowed:
            continue
        if k in VIDEO_BOOL_FIELDS:
            v = 1 if v else 0
        sets.append(f"{k}=?"); vals.append(v)
    if not sets:
        return get_video(vid)
    sets.append("updated_at=?"); vals.append(now_iso()); vals.append(vid)
    with connect() as conn:
        conn.execute(f"UPDATE videos SET {', '.join(sets)} WHERE id=?", vals)
    return get_video(vid)


def delete_video(vid: str) -> None:
    with connect() as conn:
        conn.execute("DELETE FROM videos WHERE id=?", (vid,))


# ---------------------------------------------------------------------------
# Batches and shots
# ---------------------------------------------------------------------------
def batch_from_row(row: sqlite3.Row) -> dict:
    d = dict(row)
    d["calibration_snapshot"] = _loads(d.get("calibration_snapshot"), {})
    d["summary"] = _loads(d.get("summary"), None)
    return d


def list_batches(include_empty: bool = True) -> list[dict]:
    with connect() as conn:
        rows = conn.execute("SELECT * FROM batches ORDER BY created_at DESC").fetchall()
    return [batch_from_row(r) for r in rows]


def get_batch(bid: str) -> dict | None:
    with connect() as conn:
        row = conn.execute("SELECT * FROM batches WHERE id=?", (bid,)).fetchone()
    return batch_from_row(row) if row else None


def insert_batch(data: dict) -> dict:
    cols = ["id", "name", "calibration_id", "calibration_snapshot", "status", "progress", "stage",
            "message", "error", "video_count", "ball_count", "summary", "created_at", "started_at", "finished_at"]
    values = [data["id"], data["name"], data.get("calibration_id"), _json(data.get("calibration_snapshot") or {}),
              data.get("status", "queued"), data.get("progress", 0), data.get("stage"), data.get("message"),
              data.get("error"), data.get("video_count", 0), data.get("ball_count", 0),
              _json(data.get("summary")) if data.get("summary") is not None else None,
              data.get("created_at") or now_iso(), data.get("started_at"), data.get("finished_at")]
    with connect() as conn:
        conn.execute(f"INSERT INTO batches ({','.join(cols)}) VALUES ({','.join('?' for _ in cols)})", values)
    return get_batch(data["id"])  # type: ignore[return-value]


def update_batch(bid: str, changes: dict) -> dict | None:
    allowed = {"name", "status", "progress", "stage", "message", "error", "ball_count", "summary",
               "started_at", "finished_at"}
    sets, vals = [], []
    for k, v in changes.items():
        if k not in allowed:
            continue
        if k == "summary" and v is not None:
            v = _json(v)
        sets.append(f"{k}=?"); vals.append(v)
    if not sets:
        return get_batch(bid)
    vals.append(bid)
    with connect() as conn:
        conn.execute(f"UPDATE batches SET {', '.join(sets)} WHERE id=?", vals)
    return get_batch(bid)


def delete_batch(bid: str) -> None:
    with connect() as conn:
        conn.execute("DELETE FROM shots WHERE batch_id=?", (bid,))
        conn.execute("DELETE FROM batches WHERE id=?", (bid,))


def shot_from_row(row: sqlite3.Row, with_payload: bool = True) -> dict:
    d = dict(row)
    d["settings"] = _loads(d.get("settings"), {})
    if with_payload:
        d["tracks"] = _loads(d.get("tracks"), [])
        d["rotation"] = _loads(d.get("rotation"), {})
    else:
        d.pop("tracks", None); d.pop("rotation", None)
    d["processing_meta"] = _loads(d.get("processing_meta"), {})
    return d


def list_shots(bid: str | None = None, with_payload: bool = True) -> list[dict]:
    with connect() as conn:
        if bid is None:
            rows = conn.execute("SELECT * FROM shots ORDER BY created_at, shot_index").fetchall()
        else:
            rows = conn.execute("SELECT * FROM shots WHERE batch_id=? ORDER BY shot_index", (bid,)).fetchall()
    return [shot_from_row(r, with_payload=with_payload) for r in rows]


def get_shot(sid: str, with_payload: bool = True) -> dict | None:
    with connect() as conn:
        row = conn.execute("SELECT * FROM shots WHERE id=?", (sid,)).fetchone()
    return shot_from_row(row, with_payload=with_payload) if row else None


def get_shot_row(sid: str) -> sqlite3.Row | None:
    with connect() as conn:
        return conn.execute("SELECT * FROM shots WHERE id=?", (sid,)).fetchone()


def insert_shot(data: dict) -> dict:
    cols = ["id", "batch_id", "video_id", "shot_index", "video_name", "settings", "width", "height",
            "frame_count", "container_fps", "status", "progress", "stage", "error", "tracks", "rotation",
            "processing_meta", "created_at"]
    values = [data["id"], data["batch_id"], data.get("video_id"), data.get("shot_index", 0),
              data["video_name"], _json(data.get("settings") or {}), data.get("width", 0), data.get("height", 0),
              data.get("frame_count", 0), data.get("container_fps", 0), data.get("status", "queued"),
              data.get("progress", 0), data.get("stage"), data.get("error"),
              _json(data.get("tracks")) if data.get("tracks") is not None else None,
              _json(data.get("rotation")) if data.get("rotation") is not None else None,
              _json(data.get("processing_meta")) if data.get("processing_meta") is not None else None,
              data.get("created_at") or now_iso()]
    with connect() as conn:
        conn.execute(f"INSERT INTO shots ({','.join(cols)}) VALUES ({','.join('?' for _ in cols)})", values)
    return get_shot(data["id"])  # type: ignore[return-value]


def update_shot(sid: str, changes: dict) -> dict | None:
    allowed = {"status", "progress", "stage", "error", "tracks", "rotation", "processing_meta", "settings"}
    sets, vals = [], []
    for k, v in changes.items():
        if k not in allowed:
            continue
        if k in ("tracks", "rotation", "processing_meta", "settings"):
            v = _json(v)
        sets.append(f"{k}=?"); vals.append(v)
    if not sets:
        return get_shot(sid)
    vals.append(sid)
    with connect() as conn:
        conn.execute(f"UPDATE shots SET {', '.join(sets)} WHERE id=?", vals)
    return get_shot(sid, with_payload=False)


# ---------------------------------------------------------------------------
# Calibration media (reference images / videos distinct from analysed clips)
# ---------------------------------------------------------------------------
def list_calibration_media() -> list[dict]:
    with connect() as conn:
        rows = conn.execute("SELECT * FROM calibration_media ORDER BY created_at, id").fetchall()
    return [dict(r) for r in rows]


def get_calibration_media(mid: str) -> dict | None:
    with connect() as conn:
        row = conn.execute("SELECT * FROM calibration_media WHERE id=?", (mid,)).fetchone()
    return dict(row) if row else None


def create_calibration_media(data: dict) -> dict:
    with connect() as conn:
        conn.execute(
            "INSERT INTO calibration_media (id, filename, path, kind, width, height, frame_count, fps, created_at) "
            "VALUES (?,?,?,?,?,?,?,?,?)",
            (
                data["id"], data["filename"], data["path"], data["kind"],
                int(data.get("width") or 0), int(data.get("height") or 0),
                int(data.get("frame_count") or 0), float(data.get("fps") or 0),
                data.get("created_at") or now_iso(),
            ),
        )
    return get_calibration_media(data["id"])  # type: ignore[return-value]


def delete_calibration_media(mid: str) -> None:
    with connect() as conn:
        conn.execute("DELETE FROM calibration_media WHERE id=?", (mid,))
