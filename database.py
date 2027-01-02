import os
import sqlite3
import secrets
import threading
import time as _time
from config import DB_PATH, replace_device_id_in_shared_dirs

_local = threading.local()


class _PooledConnection:
    """Thread-local connection wrapper that keeps connections open across calls

    within the same thread while exposing standard sqlite3.Connection methods.
    """
    __slots__ = ("_conn",)

    def __init__(self, conn: sqlite3.Connection):
        self._conn = conn

    def __getattr__(self, name):
        return getattr(self._conn, name)

    def __setattr__(self, name, value):
        if name == "_conn":
            super().__setattr__(name, value)
        else:
            setattr(self._conn, name, value)

    def cursor(self, *args, **kwargs):
        return self._conn.cursor(*args, **kwargs)

    def execute(self, *args, **kwargs):
        return self._conn.execute(*args, **kwargs)

    def executemany(self, *args, **kwargs):
        return self._conn.executemany(*args, **kwargs)

    def commit(self):
        return self._conn.commit()

    def rollback(self):
        return self._conn.rollback()

    def close(self):
        # Do not destroy connection; retain in thread-local cache for reuse
        pass

    def real_close(self):
        try:
            self._conn.close()
        except Exception:
            pass



def _create_raw_conn() -> sqlite3.Connection:
    conn = sqlite3.connect(DB_PATH, check_same_thread=False, timeout=30.0)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA synchronous=NORMAL")
    conn.execute("PRAGMA busy_timeout=30000")
    conn.execute("PRAGMA foreign_keys=ON")
    conn.execute("PRAGMA cache_size=-262144")
    conn.execute("PRAGMA mmap_size=2147483648")
    conn.execute("PRAGMA temp_store=MEMORY")
    return conn


_read_local = threading.local()


def _create_raw_read_conn() -> sqlite3.Connection:
    conn = sqlite3.connect(DB_PATH, check_same_thread=False, timeout=30.0, isolation_level=None)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA synchronous=NORMAL")
    conn.execute("PRAGMA busy_timeout=30000")
    conn.execute("PRAGMA query_only=ON")
    conn.execute("PRAGMA read_uncommitted=1")
    conn.execute("PRAGMA cache_size=-262144")
    conn.execute("PRAGMA mmap_size=2147483648")
    conn.execute("PRAGMA temp_store=MEMORY")
    return conn


def get_conn() -> _PooledConnection:
    conn = getattr(_local, "conn", None)
    if conn is not None:
        try:
            # Health check to ensure connection is live
            conn._conn.total_changes
            return conn
        except Exception:
            try:
                conn.real_close()
            except Exception:
                pass
            _local.conn = None

    raw_conn = _create_raw_conn()
    pooled = _PooledConnection(raw_conn)
    _local.conn = pooled
    return pooled


def get_read_conn() -> _PooledConnection:
    conn = getattr(_read_local, "conn", None)
    if conn is not None:
        try:
            conn._conn.total_changes
            return conn
        except Exception:
            try:
                conn.real_close()
            except Exception:
                pass
            _read_local.conn = None

    raw_conn = _create_raw_read_conn()
    pooled = _PooledConnection(raw_conn)
    _read_local.conn = pooled
    return pooled



def init_db():
    conn = get_conn()
    conn.row_factory = sqlite3.Row

    # 1. Migrate devices table if needed
    cursor = conn.execute("PRAGMA table_info(devices)")
    cols = {row['name'] for row in cursor.fetchall()}
    cursor = conn.execute("SELECT sql FROM sqlite_master WHERE type='table' AND name='devices'")
    res = cursor.fetchone()
    sql = res[0] if res else ""

    if res and ("device_id" not in cols or "UNIQUE" in sql.split("device_ip")[1].split(",")[0].split("\n")[0].upper()):
        # Needs migration: either device_id column is missing, or device_ip still has UNIQUE constraint
        conn.execute("ALTER TABLE devices RENAME TO devices_old")
        conn.execute("""
                     CREATE TABLE devices
                     (
                         id              INTEGER PRIMARY KEY AUTOINCREMENT,
                         device_id       TEXT UNIQUE,
                         device_name     TEXT    NOT NULL,
                         device_ip       TEXT    NOT NULL,
                         status          TEXT    NOT NULL DEFAULT 'accepted',
                         first_seen      INTEGER NOT NULL,
                         last_seen       INTEGER NOT NULL,
                         files_backed_up INTEGER NOT NULL DEFAULT 0,
                         folder_name     TEXT,
                         device_model    TEXT
                     )
                     """)
        # Copy data, handle missing device_id by using device_ip as fallback
        conn.execute("""
                     INSERT
                     OR IGNORE INTO devices (id, device_id, device_name, device_ip, status, first_seen, last_seen, files_backed_up)
                     SELECT id,
                            COALESCE(device_id, device_ip),
                            device_name,
                            device_ip,
                            status,
                            first_seen,
                            last_seen,
                            files_backed_up
                     FROM devices_old
                     """)
        conn.execute("DROP TABLE devices_old")

    # 2. Create devices table if not exists
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS devices
        (
            id
            INTEGER
            PRIMARY
            KEY
            AUTOINCREMENT,
            device_id
            TEXT
            UNIQUE,
            device_name
            TEXT
            NOT
            NULL,
            device_ip
            TEXT
            NOT
            NULL,
            status
            TEXT
            NOT
            NULL
            DEFAULT
            'accepted',
            first_seen
            INTEGER
            NOT
            NULL,
            last_seen
            INTEGER
            NOT
            NULL,
            files_backed_up
            INTEGER
            NOT
            NULL
            DEFAULT
            0,
            folder_name
            TEXT,
            device_model
            TEXT,
            username
            TEXT
        )
        """
    )

    # 2b. Add folder_name / device_model columns to existing tables that predate them
    cursor = conn.execute("PRAGMA table_info(devices)")
    existing_cols = {row['name'] for row in cursor.fetchall()}
    if 'folder_name' not in existing_cols:
        conn.execute("ALTER TABLE devices ADD COLUMN folder_name TEXT")
    if 'device_model' not in existing_cols:
        conn.execute("ALTER TABLE devices ADD COLUMN device_model TEXT")
    if 'token' not in existing_cols:
        conn.execute("ALTER TABLE devices ADD COLUMN token TEXT")
    if 'username' not in existing_cols:
        conn.execute("ALTER TABLE devices ADD COLUMN username TEXT")
    if 'total_bytes' not in existing_cols:
        conn.execute("ALTER TABLE devices ADD COLUMN total_bytes INTEGER NOT NULL DEFAULT 0")
        try:
            conn.execute("""
                UPDATE devices
                SET total_bytes = COALESCE((
                    SELECT SUM(size) FROM files WHERE files.device_id = devices.device_id
                ), 0)
            """)
        except Exception:
            pass

    # 2c. Back-fill folder_name for any pre-existing devices that have NULL there.
    #     We derive it the same way _make_folder_name() does so existing uploads
    #     (stored under device_id-named folders) start resolving to name-based
    #     folders on the next sync.  The old device_id folder on disk is NOT
    #     renamed — only NEW uploads go to the name folder.
    #     NOTE: we skip the rename to avoid breaking in-progress backups.
    null_folders = conn.execute(
        "SELECT device_id, device_name FROM devices WHERE folder_name IS NULL AND device_id IS NOT NULL"
    ).fetchall()
    import re as _re_init
    for _row in null_folders:
        _raw = (_row["device_name"] or "device").strip()
        _safe = _re_init.sub(r'[<>:"/\\|?*]', "_", _raw).strip(". ") or "device"
        conn.execute(
            "UPDATE devices SET folder_name = ? WHERE device_id = ?",
            (_safe, _row["device_id"]),
        )

    # 3. Migrate files table if needed
    cursor = conn.execute("PRAGMA table_info(files)")
    cols = {row['name'] for row in cursor.fetchall()}
    cursor = conn.execute("SELECT sql FROM sqlite_master WHERE type='table' AND name='files'")
    res = cursor.fetchone()
    sql = res[0] if res else ""

    has_device_ip = 'device_ip' in cols
    has_proper_unique = "UNIQUE(device_id, path)" in sql or "UNIQUE (device_id, path)" in sql

    if res and (not has_device_ip or not has_proper_unique):
        conn.execute("ALTER TABLE files RENAME TO files_old")
        conn.execute("""
                     CREATE TABLE files
                     (
                         id            INTEGER PRIMARY KEY AUTOINCREMENT,
                         device_id     TEXT,
                         external_id   TEXT,
                         path          TEXT    NOT NULL,
                         size          INTEGER NOT NULL,
                         modified_time INTEGER NOT NULL,
                         sha256        TEXT,
                         uploaded_time INTEGER NOT NULL,
                         device_ip     TEXT,
                         UNIQUE (device_id, path)
                     )
                     """)
        # Build column list for SELECT based on what exists in old table
        old_cols = ['id', 'path', 'size', 'modified_time', 'uploaded_time']
        for c in ['device_id', 'external_id', 'sha256']:
            if c in cols: old_cols.append(c)

        select_cols = ", ".join(old_cols)
        insert_cols = ", ".join(old_cols)

        conn.execute(f"INSERT OR IGNORE INTO files ({insert_cols}) SELECT {select_cols} FROM files_old")
        conn.execute("DROP TABLE files_old")

    # 4. Create files table if not exists
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS files
        (
            id
            INTEGER
            PRIMARY
            KEY
            AUTOINCREMENT,
            device_id
            TEXT,
            external_id
            TEXT,
            path
            TEXT
            NOT
            NULL,
            size
            INTEGER
            NOT
            NULL,
            modified_time
            INTEGER
            NOT
            NULL,
            sha256
            TEXT,
            uploaded_time
            INTEGER
            NOT
            NULL,
            device_ip
            TEXT,
            UNIQUE
        (
            device_id,
            path
        )
            )
        """
    )

    # Ensure indexes exist
    conn.execute("CREATE INDEX IF NOT EXISTS idx_files_path_meta ON files(path, size, modified_time)")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_files_device_path ON files(device_id, path)")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_files_device_ip ON files(device_ip)")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_files_device_only ON files(device_id)")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_files_device_size ON files(device_id, size)")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_files_ip_only ON files(device_ip)")
    # Expression index for zero-sort, keyset-paginated timeline queries (newest-first,
    # falling back to uploaded_time when modified_time is missing/0).
    try:
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_files_device_sort_ts ON files("
            "device_id, "
            "(CASE WHEN modified_time > 0 THEN modified_time WHEN uploaded_time > 0 THEN uploaded_time ELSE 0 END) DESC, "
            "path ASC)"
        )
    except sqlite3.OperationalError:
        pass
    conn.execute("CREATE INDEX IF NOT EXISTS idx_devices_status_seen ON devices(status, last_seen)")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_devices_device_id ON devices(device_id)")

    # 5. sync_sessions table — one row per completed/stopped/failed sync session
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS sync_sessions
        (
            id
            INTEGER
            PRIMARY
            KEY
            AUTOINCREMENT,
            device_id
            TEXT,
            device_name
            TEXT,
            started_at
            INTEGER
            NOT
            NULL,
            ended_at
            INTEGER
            NOT
            NULL,
            duration_ms
            INTEGER
            NOT
            NULL
            DEFAULT
            0,
            trigger
            TEXT
            NOT
            NULL
            DEFAULT
            'manual',
            outcome
            TEXT
            NOT
            NULL
            DEFAULT
            'completed',
            scanned
            INTEGER
            NOT
            NULL
            DEFAULT
            0,
            checked
            INTEGER
            NOT
            NULL
            DEFAULT
            0,
            uploaded
            INTEGER
            NOT
            NULL
            DEFAULT
            0,
            skipped
            INTEGER
            NOT
            NULL
            DEFAULT
            0,
            errors
            INTEGER
            NOT
            NULL
            DEFAULT
            0,
            total_files
            INTEGER
            NOT
            NULL
            DEFAULT
            0
        )
        """
    )
    conn.execute("CREATE INDEX IF NOT EXISTS idx_sessions_device ON sync_sessions(device_id, started_at DESC)")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_sessions_started ON sync_sessions(started_at DESC)")

    # 6. media_index table for memories precomputation
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS media_index
        (
            id
            INTEGER
            PRIMARY
            KEY
            AUTOINCREMENT,
            source_type
            TEXT
            NOT
            NULL,    -- 'phone' | 'shared'
            source_key
            TEXT
            NOT
            NULL,    -- device_id  | shared source id
            relative_path
            TEXT
            NOT
            NULL,
            size
            INTEGER
            NOT
            NULL,
            modified_time
            INTEGER
            NOT
            NULL,
            capture_time
            INTEGER, -- unix epoch seconds, nullable
            capture_source
            TEXT,    -- 'exif' | 'video' | 'fs_ctime'
            cap_month
            INTEGER,
            cap_day
            INTEGER,
            cap_year
            INTEGER,
            indexed_at
            INTEGER
            NOT
            NULL,
            UNIQUE
        (
            source_type,
            source_key,
            relative_path
        )
            )
        """
    )
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_media_lookup ON media_index(source_type, source_key, cap_month, cap_day)"
    )

    # 6b. Add cap_lat / cap_lon columns to media_index for place clustering
    cursor = conn.execute("PRAGMA table_info(media_index)")
    media_cols = {row['name'] for row in cursor.fetchall()}
    if 'cap_lat' not in media_cols:
        conn.execute("ALTER TABLE media_index ADD COLUMN cap_lat REAL")
    if 'cap_lon' not in media_cols:
        conn.execute("ALTER TABLE media_index ADD COLUMN cap_lon REAL")
    if 'gps_checked' not in media_cols:
        conn.execute("ALTER TABLE media_index ADD COLUMN gps_checked INTEGER NOT NULL DEFAULT 0")
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_media_geo ON media_index(source_type, source_key, cap_lat, cap_lon)"
    )
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_media_ym ON media_index(source_type, source_key, cap_year, cap_month)"
    )
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_files_uploaded ON files(device_id, uploaded_time)"
    )

    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS scan_dirs (
            source_type TEXT NOT NULL,
            source_key TEXT NOT NULL,
            dir_relpath TEXT NOT NULL,
            dir_mtime_ns INTEGER NOT NULL,
            updated_at INTEGER NOT NULL,
            PRIMARY KEY (source_type, source_key, dir_relpath)
        )
        """
    )

    # 7. One-time cleanup: remove stale duplicate file rows that may have
    #    accumulated from phone reinstalls before the insert_file deduplication
    #    fix was applied.  For each (device_ip, path) pair we keep only the row
    #    with the most recent uploaded_time (highest rowid as tie-breaker).
    #    Rows with no device_ip are left untouched.
    conn.execute(
        """
        DELETE
        FROM files
        WHERE device_ip IS NOT NULL
          AND rowid NOT IN (SELECT MAX(rowid)
                            FROM files
                            WHERE device_ip IS NOT NULL
                            GROUP BY device_ip, path)
        """
    )

    # 8. cleanup_log — tracks phone-side deletions after verified backup
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS cleanup_log
        (
            id          INTEGER PRIMARY KEY AUTOINCREMENT,
            file_id     INTEGER,
            source_id   TEXT    NOT NULL,
            path        TEXT    NOT NULL,
            size_bytes  INTEGER NOT NULL,
            deleted_at  INTEGER NOT NULL
        )
        """
    )
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_cleanup_source_path ON cleanup_log(source_id, path)"
    )
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_cleanup_deleted_at ON cleanup_log(source_id, deleted_at DESC)"
    )

    # 9. trips table for auto-generated trip albums
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS trips
        (
            id              INTEGER PRIMARY KEY AUTOINCREMENT,
            source_id       TEXT    NOT NULL,
            title           TEXT    NOT NULL,
            start_time      INTEGER NOT NULL,
            end_time        INTEGER NOT NULL,
            center_lat      REAL    NOT NULL,
            center_lon      REAL    NOT NULL,
            media_count     INTEGER NOT NULL DEFAULT 0,
            cover_media_id  INTEGER,
            created_at      INTEGER NOT NULL,
            updated_at      INTEGER NOT NULL
        )
        """
    )
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_trips_source_start ON trips(source_id, start_time DESC)"
    )

    # 10. trip_media junction table
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS trip_media
        (
            trip_id   INTEGER NOT NULL,
            media_id  INTEGER NOT NULL,
            PRIMARY KEY (trip_id, media_id),
            FOREIGN KEY (trip_id) REFERENCES trips(id) ON DELETE CASCADE,
            FOREIGN KEY (media_id) REFERENCES media_index(id) ON DELETE CASCADE
        )
        """
    )
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_trip_media_trip ON trip_media(trip_id)"
    )
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_trip_media_media ON trip_media(media_id)"
    )
    trip_media_sql_row = conn.execute(
        "SELECT sql FROM sqlite_master WHERE type='table' AND name='trip_media'"
    ).fetchone()
    trip_media_sql = (trip_media_sql_row[0] if trip_media_sql_row else "") or ""
    if trip_media_sql and "FOREIGN KEY" not in trip_media_sql.upper():
        conn.execute("PRAGMA foreign_keys=OFF")
        conn.execute("ALTER TABLE trip_media RENAME TO trip_media_old")
        conn.execute(
            """
            CREATE TABLE trip_media
            (
                trip_id   INTEGER NOT NULL,
                media_id  INTEGER NOT NULL,
                PRIMARY KEY (trip_id, media_id),
                FOREIGN KEY (trip_id) REFERENCES trips(id) ON DELETE CASCADE,
                FOREIGN KEY (media_id) REFERENCES media_index(id) ON DELETE CASCADE
            )
            """
        )
        conn.execute(
            """
            INSERT OR IGNORE INTO trip_media (trip_id, media_id)
            SELECT trip_id, media_id FROM trip_media_old
            WHERE trip_id IN (SELECT id FROM trips)
              AND media_id IN (SELECT id FROM media_index)
            """
        )
        conn.execute("DROP TABLE trip_media_old")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_trip_media_trip ON trip_media(trip_id)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_trip_media_media ON trip_media(media_id)")
        conn.execute("PRAGMA foreign_keys=ON")

    # 11. reactions table for shared media reactions
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS reactions
        (
            id          INTEGER PRIMARY KEY AUTOINCREMENT,
            media_id    INTEGER NOT NULL,
            source_id   TEXT    NOT NULL,
            emoji       TEXT    NOT NULL,
            created_at  INTEGER NOT NULL,
            scope       TEXT    NOT NULL DEFAULT 'post',
            UNIQUE (media_id, source_id, emoji, scope)
        )
        """
    )
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_reactions_media ON reactions(media_id)"
    )
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_reactions_source ON reactions(source_id)"
    )
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_reactions_lookup ON reactions(media_id, source_id)"
    )

    # 12. geocode_cache table for cached reverse geocoding place names
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS geocode_cache
        (
            lat_round   REAL NOT NULL,
            lon_round   REAL NOT NULL,
            place_name  TEXT NOT NULL,
            PRIMARY KEY (lat_round, lon_round)
        )
        """
    )

    # 13. comments table for media comments (anchored on media_index.id, like reactions)
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS comments
        (
            id          INTEGER PRIMARY KEY AUTOINCREMENT,
            media_id    INTEGER NOT NULL,
            source_id   TEXT    NOT NULL,
            text        TEXT    NOT NULL,
            created_at  INTEGER NOT NULL,
            scope       TEXT    NOT NULL DEFAULT 'post'
        )
        """
    )
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_comments_media ON comments(media_id, created_at)"
    )
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_comments_source ON comments(source_id)"
    )

    # 14. device_shares table for device-to-device file sharing (references to origin media)
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS device_shares
        (
            id                            INTEGER PRIMARY KEY AUTOINCREMENT,
            media_id                      INTEGER NOT NULL,
            source_type                   TEXT    NOT NULL,
            source_key                    TEXT    NOT NULL,
            relative_path                 TEXT    NOT NULL,
            size                          INTEGER NOT NULL DEFAULT 0,
            modified_time                 INTEGER NOT NULL DEFAULT 0,
            caption                       TEXT,
            shared_by_device_id           TEXT    NOT NULL,
            created_at                    INTEGER NOT NULL,
            share_group_id                TEXT,
            original_shared_by_device_id  TEXT,
            repost_of_share_id            INTEGER,
            is_library_reel               INTEGER NOT NULL DEFAULT 0
        )
        """
    )
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_device_shares_media ON device_shares(media_id)"
    )
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_device_shares_sharer ON device_shares(shared_by_device_id, created_at)"
    )
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_device_shares_lib ON device_shares(is_library_reel, source_type, source_key)"
    )

    # 15. device_share_targets: which devices each share is delivered to
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS device_share_targets
        (
            share_id         INTEGER NOT NULL,
            target_device_id TEXT    NOT NULL,
            seen             INTEGER NOT NULL DEFAULT 0,
            PRIMARY KEY (share_id, target_device_id),
            FOREIGN KEY (share_id) REFERENCES device_shares(id) ON DELETE CASCADE
        )
        """
    )
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_share_targets_device ON device_share_targets(target_device_id)"
    )
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_share_targets_target ON device_share_targets(target_device_id, share_id)"
    )

    # Migration: add seen to device_share_targets if not present
    existing_target_cols = {row[1] for row in conn.execute("PRAGMA table_info(device_share_targets)").fetchall()}
    if "seen" not in existing_target_cols:
        conn.execute("ALTER TABLE device_share_targets ADD COLUMN seen INTEGER NOT NULL DEFAULT 0")

    # 16. device_share_groups: one row per share call, groups multi-file posts together
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS device_share_groups
        (
            id                  TEXT    PRIMARY KEY,
            caption             TEXT,
            shared_by_device_id TEXT    NOT NULL,
            created_at          INTEGER NOT NULL,
            post_kind           TEXT,
            post_title          TEXT
        )
        """
    )
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_share_groups_sharer ON device_share_groups(shared_by_device_id, created_at)"
    )

    # Migration: add share_group_id to device_shares if not present
    existing_cols = {row[1] for row in conn.execute("PRAGMA table_info(device_shares)").fetchall()}
    if "share_group_id" not in existing_cols:
        conn.execute("ALTER TABLE device_shares ADD COLUMN share_group_id TEXT")
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_device_shares_group ON device_shares(share_group_id)"
        )
    if "original_shared_by_device_id" not in existing_cols:
        conn.execute("ALTER TABLE device_shares ADD COLUMN original_shared_by_device_id TEXT")
    if "repost_of_share_id" not in existing_cols:
        conn.execute("ALTER TABLE device_shares ADD COLUMN repost_of_share_id INTEGER")
    # Library reels are private catalogue entries for a device's backup and its
    # tagged desktop folders.  They deliberately have no delivery target, so
    # they can never leak into the normal incoming-share feed.
    if "is_library_reel" not in existing_cols:
        conn.execute("ALTER TABLE device_shares ADD COLUMN is_library_reel INTEGER NOT NULL DEFAULT 0")
    conn.execute(
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_library_reel_identity "
        "ON device_shares(source_type, source_key, relative_path) "
        "WHERE is_library_reel = 1"
    )

    # Migration: add post_kind/post_title to device_share_groups if not present
    existing_group_cols = {row[1] for row in conn.execute("PRAGMA table_info(device_share_groups)").fetchall()}
    if "post_kind" not in existing_group_cols:
        conn.execute("ALTER TABLE device_share_groups ADD COLUMN post_kind TEXT")
    if "post_title" not in existing_group_cols:
        conn.execute("ALTER TABLE device_share_groups ADD COLUMN post_title TEXT")

    # Migration: upgrade reactions table schema to include scope in UNIQUE constraint
    reactions_sql_row = conn.execute(
        "SELECT sql FROM sqlite_master WHERE type='table' AND name='reactions'"
    ).fetchone()
    reactions_sql = (reactions_sql_row[0] if reactions_sql_row else "") or ""
    if reactions_sql and "UNIQUE" in reactions_sql.upper() and ", SCOPE)" not in reactions_sql.upper() and ",SCOPE)" not in reactions_sql.upper():
        conn.execute("PRAGMA foreign_keys=OFF")
        conn.execute("ALTER TABLE reactions RENAME TO reactions_old")
        conn.execute("""
            CREATE TABLE reactions
            (
                id          INTEGER PRIMARY KEY AUTOINCREMENT,
                media_id    INTEGER NOT NULL,
                source_id   TEXT    NOT NULL,
                emoji       TEXT    NOT NULL,
                created_at  INTEGER NOT NULL,
                scope       TEXT    NOT NULL DEFAULT 'post',
                UNIQUE (media_id, source_id, emoji, scope)
            )
        """)
        old_cols = {row['name'] for row in conn.execute("PRAGMA table_info(reactions_old)").fetchall()}
        if "scope" in old_cols:
            conn.execute("""
                INSERT OR IGNORE INTO reactions (id, media_id, source_id, emoji, created_at, scope)
                SELECT id, media_id, source_id, emoji, created_at, COALESCE(scope, 'post')
                FROM reactions_old
            """)
        else:
            conn.execute("""
                INSERT OR IGNORE INTO reactions (id, media_id, source_id, emoji, created_at, scope)
                SELECT id, media_id, source_id, emoji, created_at, 'post'
                FROM reactions_old
            """)
        conn.execute("DROP TABLE reactions_old")
        conn.execute("PRAGMA foreign_keys=ON")
    else:
        existing_reaction_cols = {row[1] for row in conn.execute("PRAGMA table_info(reactions)").fetchall()}
        if "scope" not in existing_reaction_cols:
            conn.execute("ALTER TABLE reactions ADD COLUMN scope TEXT NOT NULL DEFAULT 'post'")

    conn.execute("CREATE INDEX IF NOT EXISTS idx_reactions_media ON reactions(media_id)")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_reactions_source ON reactions(source_id)")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_reactions_lookup ON reactions(media_id, source_id)")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_reactions_media_scope ON reactions(media_id, scope)")

    # Migration: add scope and parent_comment_id to comments if not present
    existing_comment_cols = {row[1] for row in conn.execute("PRAGMA table_info(comments)").fetchall()}
    if "scope" not in existing_comment_cols:
        conn.execute("ALTER TABLE comments ADD COLUMN scope TEXT NOT NULL DEFAULT 'post'")
    if "parent_comment_id" not in existing_comment_cols:
        conn.execute("ALTER TABLE comments ADD COLUMN parent_comment_id INTEGER DEFAULT NULL")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_comments_media_scope ON comments(media_id, scope)")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_comments_parent ON comments(parent_comment_id)")

    # 17. saved_reels table for bookmarked reels
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS saved_reels
        (
            id          INTEGER PRIMARY KEY AUTOINCREMENT,
            device_id   TEXT    NOT NULL,
            reel_id     TEXT    NOT NULL,
            share_id    INTEGER NOT NULL,
            media_id    INTEGER,
            created_at  INTEGER NOT NULL,
            UNIQUE (device_id, reel_id)
        )
        """
    )
    conn.execute("CREATE INDEX IF NOT EXISTS idx_saved_reels_device ON saved_reels(device_id, created_at DESC)")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_saved_reels_share ON saved_reels(share_id)")

    # Temporary browser-link challenges and scoped browser sessions.
    conn.execute("""
        CREATE TABLE IF NOT EXISTS web_login_requests (
            request_id TEXT PRIMARY KEY,
            code_hash TEXT NOT NULL UNIQUE,
            poll_hash TEXT NOT NULL,
            client_ip TEXT NOT NULL DEFAULT '',
            created_at REAL NOT NULL,
            expires_at REAL NOT NULL,
            status TEXT NOT NULL DEFAULT 'pending',
            device_id TEXT
        )
    """)
    conn.execute("CREATE INDEX IF NOT EXISTS idx_web_login_ip_created ON web_login_requests(client_ip, created_at)")
    conn.execute("""
        CREATE TABLE IF NOT EXISTS web_login_sessions (
            token_hash TEXT PRIMARY KEY,
            device_id TEXT NOT NULL,
            created_at REAL NOT NULL,
            expires_at REAL NOT NULL,
            request_id TEXT
        )
    """)
    session_cols = {row["name"] for row in conn.execute("PRAGMA table_info(web_login_sessions)").fetchall()}
    if "request_id" not in session_cols:
        conn.execute("ALTER TABLE web_login_sessions ADD COLUMN request_id TEXT")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_web_login_sessions_device ON web_login_sessions(device_id, expires_at)")

    # 18. reel_telemetry table for local analytics & view count estimation
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS reel_telemetry
        (
            id              INTEGER PRIMARY KEY AUTOINCREMENT,
            device_id       TEXT    NOT NULL,
            share_id        INTEGER NOT NULL,
            media_id        INTEGER,
            watch_time_sec  REAL    NOT NULL DEFAULT 0.0,
            duration_sec    REAL    NOT NULL DEFAULT 0.0,
            completion_rate REAL    NOT NULL DEFAULT 0.0,
            loops           INTEGER NOT NULL DEFAULT 0,
            skipped         INTEGER NOT NULL DEFAULT 0,
            created_at      INTEGER NOT NULL
        )
        """
    )
    conn.execute("CREATE INDEX IF NOT EXISTS idx_reel_telem_share ON reel_telemetry(share_id)")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_reel_telem_device ON reel_telemetry(device_id)")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_reel_telem_device_recent ON reel_telemetry(device_id, created_at DESC)")

    # 19. reel_watch_history table for reel view history
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS reel_watch_history
        (
            id              INTEGER PRIMARY KEY AUTOINCREMENT,
            device_id       TEXT    NOT NULL,
            reel_id         TEXT    NOT NULL,
            share_id        INTEGER NOT NULL,
            media_id        INTEGER,
            watched_at      INTEGER NOT NULL,
            watch_time_sec  REAL    NOT NULL DEFAULT 0.0,
            duration_sec    REAL    NOT NULL DEFAULT 0.0,
            UNIQUE (device_id, reel_id)
        )
        """
    )
    conn.execute("CREATE INDEX IF NOT EXISTS idx_watch_history_device ON reel_watch_history(device_id, watched_at DESC)")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_watch_history_share ON reel_watch_history(share_id)")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_watch_history_reel ON reel_watch_history(reel_id)")

    conn.commit()
    conn.close()


# ─── File helpers ──────────────────────────────────────────────────────────────

def is_uploaded(path, size, modified_time):
    conn = get_read_conn()
    row = conn.execute(
        "SELECT 1 FROM files WHERE path=? AND size=? AND modified_time=?",
        (path, size, modified_time),
    ).fetchone()
    conn.close()
    return row is not None


def _metadata_matches(row, size, modified_time):
    """True when a DB file row represents the same file version."""
    row_size = row["size"]
    row_mtime = row["modified_time"]

    if row_size != size:
        return False

    # Some legacy/SAF entries can have no reliable mtime. In that case, size is
    # the best metadata match available; otherwise, require exact mtime.
    return not modified_time or not row_mtime or row_mtime == modified_time


def is_uploaded_compatible(path, size, modified_time, external_id=None, device_id=None):
    conn = get_read_conn()
    path = (path or "").replace("\\", "/")

    # Try by external_id first if available
    if external_id:
        if device_id:
            rows = conn.execute(
                "SELECT size, modified_time FROM files WHERE device_id=? AND path=? AND external_id=?",
                (device_id, path, external_id),
            ).fetchall()
        else:
            rows = conn.execute(
                "SELECT size, modified_time FROM files WHERE device_id IS NULL AND path=? AND external_id=?",
                (path, external_id),
            ).fetchall()

        if any(_metadata_matches(row, size, modified_time) for row in rows):
            conn.close()
            return True

    # Then try by path/device_id
    if device_id:
        rows = conn.execute(
            "SELECT size, modified_time FROM files WHERE (device_id=? OR device_id IS NULL) AND path=?",
            (device_id, path),
        ).fetchall()
    else:
        rows = conn.execute(
            "SELECT size, modified_time FROM files WHERE device_id IS NULL AND path=?",
            (path,),
        ).fetchall()
    conn.close()
    return any(_metadata_matches(row, size, modified_time) for row in rows)


def batch_check_files(items: list[dict]):
    """
    Checks a list of file metadata against the database in fewer queries.
    Each item in items: {"path": str, "size": int, "modified_time": int, "external_id": str, "device_id": str}
    Returns a set of keys (path|mtime|size) that are present in DB.
    """
    if not items:
        return set()

    conn = get_read_conn()
    present_keys = set()

    # Group by device_id
    device_groups: dict[str, list[dict]] = {}
    for item in items:
        did = item.get("device_id") or ""
        device_groups.setdefault(did, []).append(item)

    CHUNK_SIZE = 400
    for did, group in device_groups.items():
        for chunk_idx in range(0, len(group), CHUNK_SIZE):
            chunk = group[chunk_idx:chunk_idx + CHUNK_SIZE]
            paths = [i["path"] for i in chunk]
            placeholders = ",".join(["?"] * len(paths))
            if did:
                query = f"SELECT path, size, modified_time, external_id FROM files WHERE (device_id=? OR device_id IS NULL) AND path IN ({placeholders})"
                params = [did] + paths
            else:
                query = f"SELECT path, size, modified_time, external_id FROM files WHERE device_id IS NULL AND path IN ({placeholders})"
                params = paths

            rows = conn.execute(query, params).fetchall()

            # Match rows back to items
            row_map: dict[str, list] = {}
            eid_map: dict[str, list] = {}
            for r in rows:
                p = (r["path"] or "").replace("\\", "/")
                row_map.setdefault(p, []).append(r)
                if r["external_id"]:
                    eid_map.setdefault(r["external_id"], []).append(r)

            for item in chunk:
                p = (item["path"] or "").replace("\\", "/")
                s, m, eid = item["size"], item["modified_time"], item.get("external_id")
                found = False
                if eid and eid in eid_map:
                    found = any(
                        (r["path"] or "").replace("\\", "/") == p and _metadata_matches(r, s, m)
                        for r in eid_map[eid]
                    )
                elif p in row_map:
                    for r in row_map[p]:
                        if _metadata_matches(r, s, m):
                            found = True
                            break

                if found:
                    present_keys.add(f"{item['path']}|{m}|{s}")

    conn.close()
    return present_keys



def insert_file(path, size, modified_time, uploaded_time, device_ip=None, external_id=None, sha256=None,
                device_id=None):
    conn = get_conn()
    path = (path or "").replace("\\", "/")
    # If we have device_id, we can use it for a more specific update
    if device_id:
        # Before inserting, remove any stale rows for the same path from a
        # *different* device_id on the same device_ip.  This prevents duplicate
        # file counts when a phone is reinstalled and gets a new device_id
        # without triggering the normal reinstall-merge flow (e.g. the device
        # name changed slightly so find_device_by_name_model() found no match).
        if device_ip:
            conn.execute(
                "DELETE FROM files WHERE path = ? AND device_ip = ? AND device_id != ?",
                (path, device_ip, device_id),
            )
        conn.execute(
            "INSERT INTO files (device_id, path, size, modified_time, uploaded_time, device_ip, external_id, sha256)"
            " VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
            " ON CONFLICT(device_id, path) DO UPDATE SET"
            "   size = excluded.size,"
            "   modified_time = excluded.modified_time,"
            "   uploaded_time = excluded.uploaded_time,"
            "   device_ip = excluded.device_ip,"
            "   external_id = excluded.external_id,"
            "   sha256 = excluded.sha256",
            (device_id, path, size, modified_time, uploaded_time, device_ip, external_id, sha256),
        )
    else:
        conn.execute(
            "INSERT OR REPLACE INTO files (path, size, modified_time, uploaded_time, device_ip, external_id, sha256)"
            " VALUES (?, ?, ?, ?, ?, ?, ?)",
            (path, size, modified_time, uploaded_time, device_ip, external_id, sha256),
        )
    conn.commit()
    conn.close()


def insert_file_and_touch_device(
    path: str,
    size: int,
    modified_time: int,
    uploaded_time: int,
    device_ip: str | None = None,
    external_id: str | None = None,
    sha256: str | None = None,
    device_id: str | None = None,
) -> dict:
    """Atomically insert file record, touch device timestamp, and increment counters in 1 transaction."""
    conn = get_conn()
    path = (path or "").replace("\\", "/")
    now = uploaded_time or int(_time.time())

    if device_id:
        if device_ip:
            conn.execute(
                "DELETE FROM files WHERE path = ? AND device_ip = ? AND device_id != ?",
                (path, device_ip, device_id),
            )
        conn.execute(
            "INSERT INTO files (device_id, path, size, modified_time, uploaded_time, device_ip, external_id, sha256)"
            " VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
            " ON CONFLICT(device_id, path) DO UPDATE SET"
            "   size = excluded.size,"
            "   modified_time = excluded.modified_time,"
            "   uploaded_time = excluded.uploaded_time,"
            "   device_ip = excluded.device_ip,"
            "   external_id = excluded.external_id,"
            "   sha256 = excluded.sha256",
            (device_id, path, size, modified_time, uploaded_time, device_ip, external_id, sha256),
        )
        conn.execute(
            """
            UPDATE devices 
            SET last_seen = ?, 
                device_ip = ?, 
                files_backed_up = files_backed_up + 1, 
                total_bytes = total_bytes + ? 
            WHERE device_id = ?
            """,
            (now, device_ip or "", max(0, size), device_id),
        )
        row = conn.execute(
            "SELECT files_backed_up, COALESCE(total_bytes, 0) as total_bytes FROM devices WHERE device_id = ?",
            (device_id,),
        ).fetchone()
        conn.commit()
        conn.close()
        return {
            "total_files": row["files_backed_up"] if row else 0,
            "total_size": row["total_bytes"] if row else 0,
        }
    else:
        conn.execute(
            "INSERT OR REPLACE INTO files (path, size, modified_time, uploaded_time, device_ip, external_id, sha256)"
            " VALUES (?, ?, ?, ?, ?, ?, ?)",
            (path, size, modified_time, uploaded_time, device_ip, external_id, sha256),
        )
        if device_ip:
            conn.execute(
                "UPDATE devices SET last_seen = ? WHERE device_ip = ?",
                (now, device_ip),
            )
        conn.commit()
        conn.close()
        return get_device_stats(device_ip or "", device_id)


def remove_file_record(path, size, modified_time, device_id=None):
    conn = get_conn()
    if device_id:
        conn.execute(
            "DELETE FROM files WHERE (device_id=? OR device_id IS NULL) AND path=? AND size=? AND modified_time=?",
            (device_id, path, size, modified_time),
        )
    else:
        conn.execute(
            "DELETE FROM files WHERE device_id IS NULL AND path=? AND size=? AND modified_time=?",
            (path, size, modified_time),
        )
    conn.commit()
    conn.close()


def get_stats():
    conn = get_read_conn()
    # To be perfectly accurate, we could check disk here, but for thousands of files it's slow.
    # For now, we rely on the database being the source of truth for "known" files.
    # The sync algorithm already handles missing disk files by re-requesting them.
    row = conn.execute(
        "SELECT COUNT(*) as total_files,"
        "       COALESCE(SUM(size), 0) as total_size_bytes,"
        "       MAX(uploaded_time) as last_backup_time"
        " FROM files"
    ).fetchone()
    conn.close()
    return {
        "total_files": row["total_files"] or 0,
        "total_size_bytes": row["total_size_bytes"] or 0,
        "last_backup_time": row["last_backup_time"],
    }


def get_device_stats(device_ip: str, device_id: str | None = None) -> dict:
    conn = get_read_conn()
    if device_id:
        row = conn.execute(
            "SELECT files_backed_up as total_files, COALESCE(total_bytes, 0) as total_size FROM devices WHERE device_id = ?",
            (device_id,)
        ).fetchone()
        if row and (row["total_files"] > 0 or row["total_size"] > 0):
            conn.close()
            return {
                "total_files": row["total_files"] or 0,
                "total_size": row["total_size"] or 0,
            }
        row = conn.execute(
            "SELECT COUNT(*) as total_files, COALESCE(SUM(size), 0) as total_size"
            " FROM files WHERE device_id = ?",
            (device_id,)
        ).fetchone()
        if not row or (row["total_files"] == 0 and device_ip):
            row = conn.execute(
                "SELECT COUNT(*) as total_files, COALESCE(SUM(size), 0) as total_size"
                " FROM files WHERE device_id = ? OR (device_id IS NULL AND device_ip = ?)",
                (device_id, device_ip)
            ).fetchone()
    else:
        row = conn.execute(
            "SELECT files_backed_up as total_files, COALESCE(total_bytes, 0) as total_size FROM devices WHERE device_ip = ?",
            (device_ip,)
        ).fetchone()
        if not row or (row["total_files"] == 0 and row["total_size"] == 0):
            row = conn.execute(
                "SELECT COUNT(*) as total_files, COALESCE(SUM(size), 0) as total_size"
                " FROM files WHERE device_ip = ?",
                (device_ip,)
            ).fetchone()
    conn.close()
    return {
        "total_files": row["total_files"] if row else 0,
        "total_size": row["total_size"] if row else 0,
    }


def touch_device_and_get_stats(
    device_ip: str,
    device_id: str | None = None,
    files_delta: int = 0,
    size_delta: int = 0,
) -> dict:
    """Atomically touch device last_seen, increment counters, and return updated stats in O(1) time."""
    now = int(_time.time())
    conn = get_conn()

    if not device_id:
        row = conn.execute(
            "SELECT device_id FROM devices WHERE device_ip = ? AND device_id IS NOT NULL LIMIT 1",
            (device_ip,),
        ).fetchone()
        if row:
            device_id = row["device_id"]

    if device_id:
        if files_delta > 0 or size_delta > 0:
            conn.execute(
                """
                UPDATE devices 
                SET last_seen = ?, 
                    device_ip = ?, 
                    files_backed_up = files_backed_up + ?, 
                    total_bytes = total_bytes + ? 
                WHERE device_id = ?
                """,
                (now, device_ip, max(0, files_delta), max(0, size_delta), device_id),
            )
        else:
            conn.execute(
                "UPDATE devices SET last_seen = ?, device_ip = ? WHERE device_id = ?",
                (now, device_ip, device_id),
            )

        row = conn.execute(
            "SELECT files_backed_up, COALESCE(total_bytes, 0) as total_bytes FROM devices WHERE device_id = ?",
            (device_id,),
        ).fetchone()
        conn.commit()
        conn.close()

        if row:
            return {
                "total_files": row["files_backed_up"] or 0,
                "total_size": row["total_bytes"] or 0,
            }
    else:
        conn.execute("UPDATE devices SET last_seen = ? WHERE device_ip = ?", (now, device_ip))
        conn.commit()
        conn.close()

    return get_device_stats(device_ip, device_id)


# ─── Device helpers ────────────────────────────────────────────────────────────

def _make_folder_name(device_name: str) -> str:
    """Derive a safe, human-readable folder name from the device name.
    This is set once when the device is first registered and never changes,
    so the folder always reflects the device's name."""
    import re as _re
    name = (device_name or "device").strip()
    # Replace characters that are illegal in Windows/Linux directory names
    safe = _re.sub(r'[<>:"/\\|?*]', '_', name)
    safe = safe.strip('. ')  # no leading/trailing dots or spaces
    return safe or "device"


def upsert_device(
        device_name: str,
        device_ip: str,
        device_id: str | None = None,
        device_model: str | None = None,
        username: str | None = None,
) -> None:
    """Insert a new device or update its name/last_seen.

    folder_name is set ONCE on first insert and never updated afterward,
    so the on-disk backup folder always keeps the original device name.
    """
    now = int(_time.time())
    conn = get_conn()
    if device_id:
        # Check if a folder_name already exists for this device_id
        row = conn.execute(
            "SELECT folder_name FROM devices WHERE device_id = ?", (device_id,)
        ).fetchone()
        existing_folder = row["folder_name"] if row else None
        folder_name = existing_folder or _make_folder_name(device_name)

        conn.execute(
            """
            INSERT INTO devices (device_id, device_name, device_ip, status, first_seen, last_seen, folder_name,
                                 device_model, username)
            VALUES (?, ?, ?, 'accepted', ?, ?, ?, ?, ?) ON CONFLICT(device_id) DO
            UPDATE SET
                device_name = excluded.device_name,
                device_ip = excluded.device_ip,
                last_seen = excluded.last_seen,
                status = 'accepted',
                device_model = COALESCE (devices.device_model, excluded.device_model),
                folder_name = COALESCE (devices.folder_name, excluded.folder_name),
                username = COALESCE (excluded.username, devices.username)
            """,
            (device_id, device_name, device_ip, now, now, folder_name, device_model, username),
        )
    else:
        # Legacy fallback: try to update by IP if device_id is missing
        res = conn.execute(
            "UPDATE devices SET device_name=?, last_seen=? WHERE device_ip=? AND device_id IS NULL",
            (device_name, now, device_ip),
        )
        if res.rowcount == 0:
            folder_name = _make_folder_name(device_name)
            conn.execute(
                """
                INSERT INTO devices (device_name, device_ip, status, first_seen, last_seen, folder_name, device_model, username)
                VALUES (?, ?, 'accepted', ?, ?, ?, ?, ?)
                """,
                (device_name, device_ip, now, now, folder_name, device_model, username),
            )
    conn.commit()
    conn.close()

    if device_id:
        ensure_device_token(device_id)

    # Recalculate file count accurately
    touch_device(device_ip, device_id, files_delta=None)

    try:
        from state import update_device_display_name_cache
        disp = get_device_display_name(device_id or device_ip)
        if device_id:
            update_device_display_name_cache(identifier=device_id, name=disp)
        if device_ip:
            update_device_display_name_cache(identifier=device_ip, name=disp)
    except Exception:
        pass


def set_device_username(device_id: str, username: str | None) -> None:
    device_id = (device_id or "").strip()
    if not device_id:
        return
    conn = get_conn()
    conn.execute(
        "UPDATE devices SET username = ? WHERE device_id = ?",
        ((username or "").strip() or None, device_id),
    )
    conn.commit()
    conn.close()

    try:
        from state import update_device_display_name_cache
        disp = get_device_display_name(device_id)
        update_device_display_name_cache(identifier=device_id, name=disp)
    except Exception:
        pass


def _generate_device_token() -> str:
    return secrets.token_urlsafe(32)


def ensure_device_token(device_id: str) -> str:
    """Return the per-device auth token, creating one if missing."""
    conn = get_conn()
    row = conn.execute(
        "SELECT token FROM devices WHERE device_id = ?", (device_id,)
    ).fetchone()
    if row and row["token"]:
        token = row["token"]
        conn.close()
        return token

    token = _generate_device_token()
    conn.execute(
        "UPDATE devices SET token = ? WHERE device_id = ?",
        (token, device_id),
    )
    conn.commit()
    conn.close()
    return token


def verify_device_token(device_id: str, token: str) -> bool:
    if not device_id or not token:
        return False
    conn = get_read_conn()
    row = conn.execute(
        "SELECT 1 FROM devices WHERE device_id = ? AND token = ? AND status = 'accepted'",
        (device_id, token),
    ).fetchone()
    conn.close()
    return row is not None


def get_files_for_device(device_id: str, prefix: str = "") -> list[dict]:
    conn = get_read_conn()
    if prefix:
        norm = prefix.strip("/")
        norm_dir = f"{norm}/%"
        rows = conn.execute(
            "SELECT path, size, modified_time, sha256, uploaded_time FROM files WHERE device_id = ? AND (path = ? OR path LIKE ?) ORDER BY path",
            (device_id, norm, norm_dir),
        ).fetchall()
    else:
        rows = conn.execute(
            "SELECT path, size, modified_time, sha256, uploaded_time FROM files WHERE device_id = ? ORDER BY path",
            (device_id,),
        ).fetchall()
    conn.close()
    return [dict(r) for r in rows]


def get_files_browse(device_id: str, prefix: str) -> tuple[list[dict], list[dict]]:
    conn = get_read_conn()
    like_pattern = f"{prefix}%" if prefix else "%"
    rows = conn.execute(
        "SELECT path, size, modified_time, sha256, uploaded_time FROM files WHERE device_id = ? AND path LIKE ? ORDER BY path",
        (device_id, like_pattern),
    ).fetchall()
    conn.close()

    prefix_len = len(prefix)
    folders: dict[str, dict] = {}
    files: list[dict] = []
    for r in rows:
        path = r["path"]
        if prefix and not path.startswith(prefix):
            continue
        rest = path[prefix_len:]
        if not rest:
            continue
        slash_idx = rest.find("/")
        if slash_idx == -1:
            files.append(dict(r))
        else:
            folder_name = rest[:slash_idx]
            entry = folders.setdefault(
                folder_name,
                {"name": folder_name, "path": prefix + folder_name, "file_count": 0, "total_size": 0},
            )
            entry["file_count"] += 1
            entry["total_size"] += r["size"] or 0

    return list(folders.values()), files


def search_files_for_device(device_id: str, query: str, limit: int = 500) -> list[dict]:
    conn = get_read_conn()
    escaped = query.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    rows = conn.execute(
        "SELECT path, size, modified_time, sha256, uploaded_time FROM files "
        "WHERE device_id = ? AND path LIKE ? ESCAPE '\\' ORDER BY path LIMIT ?",
        (device_id, f"%{escaped}%", max(1, min(limit, 500))),
    ).fetchall()
    conn.close()
    return [dict(r) for r in rows]


def get_device_folder_name(device_id: str) -> str | None:
    """Return the stable on-disk folder_name for a device_id, or None if not found."""
    conn = get_read_conn()
    row = conn.execute(
        "SELECT folder_name FROM devices WHERE device_id = ?", (device_id,)
    ).fetchone()
    conn.close()
    return row["folder_name"] if row else None


def get_device_by_id(device_id: str) -> dict | None:
    """Retrieve full device row by device_id."""
    if not device_id:
        return None
    conn = get_read_conn()
    row = conn.execute(
        "SELECT * FROM devices WHERE device_id = ? LIMIT 1",
        (device_id,),
    ).fetchone()
    conn.close()
    return dict(row) if row else None


def format_device_display_name(
        dev: dict | None = None,
        *,
        username: str | None = None,
        device_name: str | None = None,
        device_model: str | None = None,
        device_id: str | None = None,
        fallback: str | None = None,
) -> str:
    """Format a device's display name consistently as 'username (device_name)'.

    If both username and device name/model are available: 'username (device_name)'
    If only username is available: 'username'
    If only device name/model is available: 'device_name'
    Otherwise: fallback or device_id or 'Unknown device'
    """
    if dev:
        username = username if username is not None else dev.get("username")
        device_name = device_name if device_name is not None else dev.get("device_name")
        device_model = device_model if device_model is not None else dev.get("device_model")
        device_id = device_id if device_id is not None else (dev.get("device_id") or dev.get("target_device_id"))

    u = (username or "").strip()
    d = (device_name or "").strip()
    m = (device_model or "").strip()
    did = (device_id or "").strip()
    fb = (fallback or "").strip()

    if did == "desktop-server" or fb == "desktop-server":
        srv_name = d or m
        if not srv_name:
            try:
                import platform
                from config import load_config
                cfg = load_config()
                srv_name = (cfg.get("DESKTOP_NAME") or "").strip() or platform.node() or "Desktop Server"
            except Exception:
                srv_name = "Desktop Server"
        if u:
            return f"{u} ({srv_name})"
        return srv_name

    name = d or m
    if u and name:
        return f"{u} ({name})"
    if u:
        return u
    if name:
        return name
    return fb or did or "Unknown device"


def get_device_display_name(identifier: str | None, fallback: str | None = None) -> str:
    """Look up a device or source by device_id, device_ip, or shared folder ID,
    and return its human-readable display name (e.g. 'Abir (Redmi Note 10s)').
    """
    if not identifier:
        return fallback or "Unknown device"

    identifier_str = str(identifier).strip()
    if not identifier_str:
        return fallback or "Unknown device"

    if identifier_str == "desktop-server":
        try:
            from config import load_config
            cfg = load_config()
            return (cfg.get("DESKTOP_NAME") or "").strip() or "Desktop Server"
        except Exception:
            return "Desktop Server"

    # Try lookup in devices table by device_id or device_ip
    try:
        conn = get_read_conn()
        row = conn.execute(
            "SELECT username, device_name, device_model, device_id, device_ip "
            "FROM devices WHERE device_id = ? OR device_ip = ? LIMIT 1",
            (identifier_str, identifier_str),
        ).fetchone()
        conn.close()
        if row:
            return format_device_display_name(dict(row), fallback=fallback or identifier_str)
    except Exception:
        pass

    # Check shared folders
    try:
        from config import get_shared_dirs
        shared_dirs = get_shared_dirs()
        for entry in shared_dirs:
            if entry.get("id") == identifier_str:
                label = entry.get("label") or entry.get("path")
                return f"Shared: {label}" if label else identifier_str
    except Exception:
        pass

    return fallback or identifier_str


def ensure_desktop_device(name: str | None = None) -> None:
    """Register or update the desktop server row in the devices table so that
    SQL queries joining `devices d ON d.device_id = ds.shared_by_device_id`
    will always resolve `shared_by_name` to the server's configured DESKTOP_NAME."""
    try:
        import platform
        from config import load_config
        cfg = load_config()
        display_name = (name or cfg.get("DESKTOP_NAME") or "").strip() or platform.node() or "Desktop Server"
        upsert_device(
            device_name=display_name,
            device_ip="127.0.0.1",
            device_id="desktop-server",
            device_model="Desktop Server",
        )
    except Exception:
        pass



def find_device_by_name_model(
        device_name: str, device_model: str | None
) -> dict | None:
    """Find an existing accepted device by name AND model.
    Used to detect a reinstalled app that got a new device_id.
    Returns the full device row or None.

    We only attempt a match when device_model is available — name-only matches
    are too ambiguous (e.g. multiple "Android Device" entries from different
    phones) and could cause incorrect merges.
    """
    if not device_model:
        # Without a model identifier it's unsafe to auto-merge — bail out.
        return None
    conn = get_read_conn()
    row = conn.execute(
        "SELECT * FROM devices WHERE TRIM(device_name)=? COLLATE NOCASE AND TRIM(device_model)=? COLLATE NOCASE AND status='accepted' LIMIT 1",
        (device_name.strip(), device_model.strip()),
    ).fetchone()
    conn.close()
    return dict(row) if row else None


def merge_device_id(old_device_id: str, new_device_id: str, new_device_ip: str) -> dict[str, int]:
    """Transfer every device-owned record to an ID issued after an app reinstall.

    A device ID is used for more than backup rows: it is also a share recipient,
    post author, media source, reaction/comment author, saved reels bookmark,
    repost creator/original author, and a shared-folder permission tag.
    Moving only ``files.device_id`` made a successfully recovered device appear
    to lose its feed, saved reels, and folder access. This function moves those
    references together, while retaining the original device row (and therefore
    its stable on-disk backup folder and profile username).
    """
    old_device_id = (old_device_id or "").strip()
    new_device_id = (new_device_id or "").strip()
    if not old_device_id or not new_device_id or old_device_id == new_device_id:
        return {"folder_tags": 0, "share_targets": 0, "shared_posts": 0, "saved_reels": 0}

    now = int(_time.time())
    conn = get_conn()
    try:
        conn.execute("BEGIN")

        # A partially completed reconnect can leave a few rows under the new
        # ID.  Keep the older backup rows on collisions so recovery never loses
        # files that existed before the reinstall.
        conn.execute(
            """
            DELETE FROM files AS new_file
            WHERE new_file.device_id = ?
              AND EXISTS (
                  SELECT 1 FROM files AS old_file
                  WHERE old_file.device_id = ? AND old_file.path = new_file.path
              )
            """,
            (new_device_id, old_device_id),
        )
        conn.execute(
            "UPDATE files SET device_id = ? WHERE device_id = ?",
            (new_device_id, old_device_id),
        )
        conn.execute(
            "UPDATE sync_sessions SET device_id = ? WHERE device_id = ?",
            (new_device_id, old_device_id),
        )
        conn.execute(
            "UPDATE cleanup_log SET source_id = ? WHERE source_id = ?",
            (new_device_id, old_device_id),
        )
        conn.execute(
            "UPDATE trips SET source_id = ? WHERE source_id = ?",
            (new_device_id, old_device_id),
        )
        conn.execute(
            """
            DELETE FROM reactions AS old_reaction
            WHERE old_reaction.source_id = ?
              AND EXISTS (
                  SELECT 1 FROM reactions AS new_reaction
                  WHERE new_reaction.media_id = old_reaction.media_id
                    AND new_reaction.emoji = old_reaction.emoji
                    AND new_reaction.source_id = ?
              )
            """,
            (old_device_id, new_device_id),
        )
        conn.execute(
            "UPDATE reactions SET source_id = ? WHERE source_id = ?",
            (new_device_id, old_device_id),
        )
        conn.execute(
            "UPDATE comments SET source_id = ? WHERE source_id = ?",
            (new_device_id, old_device_id),
        )

        # Preserve a single media identity where an interrupted reconnect has
        # already indexed the same path under the new ID.  Feed reactions,
        # comments, trip membership, and post rows are redirected to the old
        # media ID before the duplicate row is removed.
        duplicate_media = conn.execute(
            """
            SELECT old_media.id AS old_id, new_media.id AS new_id
            FROM media_index AS old_media
            JOIN media_index AS new_media
              ON new_media.source_type = old_media.source_type
             AND new_media.relative_path = old_media.relative_path
            WHERE old_media.source_key = ?
              AND new_media.source_key = ?
              AND old_media.source_type IN ('phone', 'rewind', 'rewind_shared', 'quiz_shared', 'direct_post_shared', 'device', 'reel_backup')
            """,
            (old_device_id, new_device_id),
        ).fetchall()
        for media in duplicate_media:
            old_id, new_id = media["old_id"], media["new_id"]
            conn.execute("UPDATE device_shares SET media_id = ? WHERE media_id = ?", (old_id, new_id))
            conn.execute(
                "UPDATE trips SET cover_media_id = ? WHERE cover_media_id = ?",
                (old_id, new_id),
            )
            conn.execute(
                "INSERT OR IGNORE INTO trip_media (trip_id, media_id) "
                "SELECT trip_id, ? FROM trip_media WHERE media_id = ?",
                (old_id, new_id),
            )
            conn.execute("DELETE FROM trip_media WHERE media_id = ?", (new_id,))
            conn.execute(
                "INSERT OR IGNORE INTO reactions (media_id, source_id, emoji, created_at) "
                "SELECT ?, source_id, emoji, created_at FROM reactions WHERE media_id = ?",
                (old_id, new_id),
            )
            conn.execute("DELETE FROM reactions WHERE media_id = ?", (new_id,))
            conn.execute("UPDATE comments SET media_id = ? WHERE media_id = ?", (old_id, new_id))
            conn.execute("UPDATE saved_reels SET media_id = ? WHERE media_id = ?", (old_id, new_id))
            conn.execute("UPDATE reel_watch_history SET media_id = ? WHERE media_id = ?", (old_id, new_id))
            conn.execute("UPDATE reel_telemetry SET media_id = ? WHERE media_id = ?", (old_id, new_id))
            conn.execute("DELETE FROM media_index WHERE id = ?", (new_id,))

        # The backup/media caches use the device ID as their source key.  Their
        # old entries remain valid because the device's folder_name is retained.
        source_types = ("phone", "rewind", "rewind_shared", "quiz_shared", "direct_post_shared", "device", "reel_backup")
        placeholders = ",".join("?" for _ in source_types)
        conn.execute(
            f"UPDATE media_index SET source_key = ? WHERE source_key = ? AND source_type IN ({placeholders})",
            (new_device_id, old_device_id, *source_types),
        )

        # scan_dirs has a composite primary key, so merge the old cache into an
        # existing new-ID cache before removing stale old-ID rows.
        conn.execute(
            """
            UPDATE scan_dirs AS new_dir
            SET dir_mtime_ns = MAX(new_dir.dir_mtime_ns, old_dir.dir_mtime_ns),
                updated_at = MAX(new_dir.updated_at, old_dir.updated_at)
            FROM scan_dirs AS old_dir
            WHERE new_dir.source_type = old_dir.source_type
              AND new_dir.dir_relpath = old_dir.dir_relpath
              AND new_dir.source_type = 'phone'
              AND new_dir.source_key = ? AND old_dir.source_key = ?
            """,
            (new_device_id, old_device_id),
        )
        conn.execute(
            """
            INSERT OR IGNORE INTO scan_dirs
                (source_type, source_key, dir_relpath, dir_mtime_ns, updated_at)
            SELECT source_type, ?, dir_relpath, dir_mtime_ns, updated_at
            FROM scan_dirs
            WHERE source_type = 'phone' AND source_key = ?
            """,
            (new_device_id, old_device_id),
        )
        conn.execute(
            "DELETE FROM scan_dirs WHERE source_type = 'phone' AND source_key = ?",
            (old_device_id,),
        )

        # Move posts written by the old installation, including the source key
        # needed to serve phone media after the reconnect.
        shared_posts = conn.execute(
            "SELECT COUNT(*) AS count FROM device_shares "
            "WHERE shared_by_device_id = ? OR (source_key = ? AND source_type IN ('phone', 'rewind', 'rewind_shared', 'quiz_shared', 'direct_post_shared', 'device', 'reel_backup'))",
            (old_device_id, old_device_id),
        ).fetchone()["count"]
        conn.execute(
            "UPDATE device_shares SET shared_by_device_id = ? WHERE shared_by_device_id = ?",
            (new_device_id, old_device_id),
        )
        conn.execute(
            "UPDATE device_shares SET original_shared_by_device_id = ? WHERE original_shared_by_device_id = ?",
            (new_device_id, old_device_id),
        )
        conn.execute(
            "UPDATE device_shares SET source_key = ? WHERE source_key = ? "
            "AND source_type IN ('phone', 'rewind', 'rewind_shared', 'quiz_shared', 'direct_post_shared', 'device', 'reel_backup')",
            (new_device_id, old_device_id),
        )
        conn.execute(
            "UPDATE device_share_groups SET shared_by_device_id = ? WHERE shared_by_device_id = ?",
            (new_device_id, old_device_id),
        )

        # A target pair is unique.  When both IDs exist for a share, retain an
        # unread status if either record was unread, then remove the old target.
        share_targets = conn.execute(
            "SELECT COUNT(*) AS count FROM device_share_targets WHERE target_device_id = ?",
            (old_device_id,),
        ).fetchone()["count"]
        conn.execute(
            """
            UPDATE device_share_targets AS new_target
            SET seen = 0
            WHERE new_target.target_device_id = ?
              AND EXISTS (
                  SELECT 1 FROM device_share_targets AS old_target
                  WHERE old_target.share_id = new_target.share_id
                    AND old_target.target_device_id = ?
                    AND old_target.seen = 0
              )
            """,
            (new_device_id, old_device_id),
        )
        conn.execute(
            """
            INSERT OR IGNORE INTO device_share_targets (share_id, target_device_id, seen)
            SELECT share_id, ?, seen
            FROM device_share_targets
            WHERE target_device_id = ?
            """,
            (new_device_id, old_device_id),
        )
        conn.execute(
            "DELETE FROM device_share_targets WHERE target_device_id = ?",
            (old_device_id,),
        )

        # Migrate saved_reels
        saved_reels_count = conn.execute(
            "SELECT COUNT(*) AS count FROM saved_reels WHERE device_id = ?",
            (old_device_id,),
        ).fetchone()["count"]
        conn.execute(
            """
            DELETE FROM saved_reels AS new_saved
            WHERE new_saved.device_id = ?
              AND EXISTS (
                  SELECT 1 FROM saved_reels AS old_saved
                  WHERE old_saved.device_id = ? AND old_saved.reel_id = new_saved.reel_id
              )
            """,
            (new_device_id, old_device_id),
        )
        conn.execute(
            "UPDATE saved_reels SET device_id = ? WHERE device_id = ?",
            (new_device_id, old_device_id),
        )

        # Migrate reel_telemetry
        conn.execute(
            "UPDATE reel_telemetry SET device_id = ? WHERE device_id = ?",
            (new_device_id, old_device_id),
        )

        # Migrate reel_watch_history
        conn.execute(
            """
            DELETE FROM reel_watch_history AS new_hist
            WHERE new_hist.device_id = ?
              AND EXISTS (
                  SELECT 1 FROM reel_watch_history AS old_hist
                  WHERE old_hist.device_id = ? AND old_hist.reel_id = new_hist.reel_id
              )
            """,
            (new_device_id, old_device_id),
        )
        conn.execute(
            "UPDATE reel_watch_history SET device_id = ? WHERE device_id = ?",
            (new_device_id, old_device_id),
        )

        # Avoid collision if new_device_id already has a device entry
        conn.execute(
            "DELETE FROM devices WHERE device_id = ? AND device_id != ?",
            (new_device_id, old_device_id),
        )

        # Update the device row last.  Its stable folder_name and token move
        # intact to the new ID, preserving username and profile info.
        conn.execute(
            "UPDATE devices SET device_id=?, device_ip=?, last_seen=? WHERE device_id=?",
            (new_device_id, new_device_ip, now, old_device_id),
        )
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()

    # Folder permission tags live outside SQLite.  Update them only once all
    # database references have committed so a later reconnect can safely retry.
    folder_tags = replace_device_id_in_shared_dirs(old_device_id, new_device_id)
    return {
        "folder_tags": folder_tags,
        "share_targets": share_targets,
        "shared_posts": shared_posts,
        "saved_reels": saved_reels_count,
    }


def touch_device(device_ip: str, device_id: str | None = None, files_delta: int | None = 0) -> None:
    """Update last_seen timestamp and file counter for a device efficiently."""
    now = int(_time.time())
    conn = get_conn()

    # If device_id is missing, try to resolve it from the devices table
    if not device_id:
        row = conn.execute("SELECT device_id FROM devices WHERE device_ip = ? AND device_id IS NOT NULL LIMIT 1",
                           (device_ip,)).fetchone()
        if row:
            device_id = row["device_id"]

    if device_id:
        if files_delta == 0:
            conn.execute(
                "UPDATE devices SET last_seen = ?, device_ip = ? WHERE device_id = ?",
                (now, device_ip, device_id),
            )
        elif files_delta is not None and files_delta > 0:
            conn.execute(
                "UPDATE devices SET last_seen = ?, device_ip = ?, files_backed_up = files_backed_up + ? WHERE device_id = ?",
                (now, device_ip, files_delta, device_id),
            )
        else:
            # Full recount
            row = conn.execute(
                "SELECT COUNT(*) as count FROM files WHERE device_id = ?",
                (device_id,)
            ).fetchone()
            count = row["count"] if row else 0
            conn.execute(
                "UPDATE devices SET last_seen = ?, device_ip = ?, files_backed_up = ? WHERE device_id = ?",
                (now, device_ip, count, device_id),
            )
    else:
        if files_delta == 0:
            conn.execute(
                "UPDATE devices SET last_seen = ? WHERE device_ip = ?",
                (now, device_ip),
            )
        elif files_delta is not None and files_delta > 0:
            conn.execute(
                "UPDATE devices SET last_seen = ?, files_backed_up = files_backed_up + ? WHERE device_ip = ?",
                (now, files_delta, device_ip),
            )
        else:
            row = conn.execute(
                "SELECT COUNT(*) as count FROM files WHERE device_ip = ?",
                (device_ip,)
            ).fetchone()
            count = row["count"] if row else 0
            conn.execute(
                "UPDATE devices SET last_seen = ?, files_backed_up = ? WHERE device_ip = ?",
                (now, count, device_ip),
            )

    conn.commit()
    conn.close()


def get_devices() -> list[dict]:
    conn = get_read_conn()
    rows = conn.execute(
        "SELECT * FROM devices WHERE status='accepted' ORDER BY last_seen DESC"
    ).fetchall()
    conn.close()
    return [dict(r) for r in rows]


def remove_device(device_id: int) -> None:
    conn = get_conn()
    conn.execute("DELETE FROM devices WHERE id=?", (device_id,))
    conn.commit()
    conn.close()


def is_device_known(device_ip: str, device_id: str | None = None) -> bool:
    conn = get_read_conn()
    if device_id:
        row = conn.execute(
            "SELECT 1 FROM devices WHERE device_id=? AND status='accepted'",
            (device_id,),
        ).fetchone()
    else:
        row = conn.execute(
            "SELECT 1 FROM devices WHERE device_ip=? AND status='accepted'",
            (device_ip,),
        ).fetchone()
    conn.close()
    return row is not None


# ─── Sync session helpers ──────────────────────────────────────────────────────

def insert_sync_session(
        device_id: str | None,
        device_name: str | None,
        started_at: int,
        ended_at: int,
        duration_ms: int,
        trigger: str,
        outcome: str,
        scanned: int = 0,
        checked: int = 0,
        uploaded: int = 0,
        skipped: int = 0,
        errors: int = 0,
        total_files: int = 0,
) -> int:
    """Insert one sync session record and return its new id."""
    conn = get_conn()
    cur = conn.execute(
        """
        INSERT INTO sync_sessions
        (device_id, device_name, started_at, ended_at, duration_ms,
         trigger, outcome, scanned, checked, uploaded, skipped, errors, total_files)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (device_id, device_name, started_at, ended_at, duration_ms,
         trigger, outcome, scanned, checked, uploaded, skipped, errors, total_files),
    )
    conn.commit()
    row_id = cur.lastrowid
    conn.close()
    return row_id


def get_sync_sessions(device_id: str | None = None, limit: int = 100, offset: int = 0) -> list[dict]:
    """Return sync sessions newest-first, optionally filtered by device with pagination."""
    conn = get_read_conn()
    if device_id:
        rows = conn.execute(
            "SELECT * FROM sync_sessions WHERE device_id=? ORDER BY started_at DESC LIMIT ? OFFSET ?",
            (device_id, limit, offset),
        ).fetchall()
    else:
        rows = conn.execute(
            "SELECT * FROM sync_sessions ORDER BY started_at DESC LIMIT ? OFFSET ?",
            (limit, offset),
        ).fetchall()
    conn.close()
    return [dict(r) for r in rows]


def get_sync_sessions_count(device_id: str | None = None) -> int:
    """Return total count of recorded sync sessions, optionally filtered by device."""
    conn = get_read_conn()
    if device_id:
        row = conn.execute("SELECT COUNT(*) AS c FROM sync_sessions WHERE device_id=?", (device_id,)).fetchone()
    else:
        row = conn.execute("SELECT COUNT(*) AS c FROM sync_sessions").fetchone()
    conn.close()
    return int(row[0]) if row else 0


def clear_sync_sessions(device_id: str | None = None) -> None:
    """Delete all sessions, or only those for a specific device."""
    conn = get_conn()
    if device_id:
        conn.execute("DELETE FROM sync_sessions WHERE device_id=?", (device_id,))
    else:
        conn.execute("DELETE FROM sync_sessions")
    conn.commit()
    conn.close()


# ─── Media Index / Memories helpers ──────────────────────────────────────────

def upsert_media_index_row(
        source_type: str,
        source_key: str,
        relative_path: str,
        size: int,
        modified_time: int,
        capture_time: int | None,
        capture_source: str | None,
        cap_month: int | None,
        cap_day: int | None,
        cap_year: int | None,
        indexed_at: int,
        cap_lat: float | None = None,
        cap_lon: float | None = None,
        gps_checked: bool = False,
) -> None:
    conn = get_conn()
    conn.execute(
        """
        INSERT INTO media_index (source_type, source_key, relative_path, size, modified_time,
                                 capture_time, capture_source, cap_month, cap_day, cap_year, indexed_at,
                                 cap_lat, cap_lon, gps_checked)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(source_type, source_key, relative_path) DO
        UPDATE SET
            size =excluded.size,
            modified_time=excluded.modified_time,
            capture_time=excluded.capture_time,
            capture_source=excluded.capture_source,
            cap_month=excluded.cap_month,
            cap_day=excluded.cap_day,
            cap_year=excluded.cap_year,
            indexed_at=excluded.indexed_at,
            cap_lat=excluded.cap_lat,
            cap_lon=excluded.cap_lon,
            gps_checked=excluded.gps_checked
        """,
        (
            source_type,
            source_key,
            relative_path,
            size,
            modified_time,
            capture_time,
            capture_source,
            cap_month,
            cap_day,
            cap_year,
            indexed_at,
            cap_lat,
            cap_lon,
            1 if gps_checked else 0,
        ),
    )
    conn.commit()
    conn.close()


def batch_upsert_media_index_rows(rows: list[dict]) -> None:
    """Bulk insert or update media_index entries in a single transaction."""
    if not rows:
        return
    conn = get_conn()
    params = [
        (
            r["source_type"],
            r["source_key"],
            r["relative_path"],
            r["size"],
            r["modified_time"],
            r.get("capture_time"),
            r.get("capture_source"),
            r.get("cap_month"),
            r.get("cap_day"),
            r.get("cap_year"),
            r.get("indexed_at"),
            r.get("cap_lat"),
            r.get("cap_lon"),
            1 if r.get("gps_checked") else 0,
        )
        for r in rows
    ]
    conn.executemany(
        """
        INSERT INTO media_index (source_type, source_key, relative_path, size, modified_time,
                                 capture_time, capture_source, cap_month, cap_day, cap_year, indexed_at,
                                 cap_lat, cap_lon, gps_checked)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(source_type, source_key, relative_path) DO UPDATE SET
            size = excluded.size,
            modified_time = excluded.modified_time,
            capture_time = excluded.capture_time,
            capture_source = excluded.capture_source,
            cap_month = excluded.cap_month,
            cap_day = excluded.cap_day,
            cap_year = excluded.cap_year,
            indexed_at = excluded.indexed_at,
            cap_lat = excluded.cap_lat,
            cap_lon = excluded.cap_lon,
            gps_checked = excluded.gps_checked
        """,
        params,
    )
    conn.commit()
    conn.close()


def get_media_index_stats() -> dict:
    conn = get_read_conn()
    row = conn.execute(
        "SELECT COUNT(*) AS c, MAX(indexed_at) AS last FROM media_index"
    ).fetchone()
    conn.close()
    return {"files": row["c"] or 0, "last_indexed_at": row["last"]}


def clear_media_index() -> int:
    conn = get_conn()
    row = conn.execute("SELECT COUNT(*) AS c FROM media_index").fetchone()
    count = row["c"] or 0
    conn.execute("DELETE FROM media_index")
    conn.execute("DELETE FROM scan_dirs")
    conn.commit()
    conn.close()
    return count


def get_media_index_cache(source_type: str, source_key: str) -> dict[str, tuple[int, int, str | None, float | None, bool]]:

    """Return {relative_path: (size, modified_time, capture_source, cap_lat, gps_checked)} for a given source."""
    conn = get_read_conn()
    rows = conn.execute(
        "SELECT relative_path, size, modified_time, capture_source, cap_lat, gps_checked FROM media_index WHERE source_type = ? AND source_key = ?",
        (source_type, source_key),
    ).fetchall()
    conn.close()
    return {r["relative_path"]: (r["size"], r["modified_time"], r["capture_source"], r["cap_lat"], bool(r["gps_checked"])) for r in rows}


def get_media_for_day(
        source_type_and_keys: list[tuple[str, str]],
        month: int,
        day: int,
        exclude_year: int,
) -> list[dict]:
    if not source_type_and_keys:
        return []
    conn = get_read_conn()
    or_clauses = []
    params: list = []
    for stype, skey in source_type_and_keys:
        or_clauses.append("(source_type = ? AND source_key = ?)")
        params.extend([stype, skey])

    where_source = " OR ".join(or_clauses)
    params.extend([month, day, exclude_year])

    sql = f"""
        SELECT source_type, source_key, relative_path, size, modified_time, capture_time, capture_source, cap_month, cap_day, cap_year
        FROM media_index
        WHERE ({where_source})
          AND cap_month = ?
          AND cap_day = ?
          AND (cap_year IS NULL OR cap_year != ?)
        ORDER BY capture_time DESC, relative_path ASC
    """
    rows = conn.execute(sql, params).fetchall()
    conn.close()
    return [dict(r) for r in rows]


def get_media_for_days_multi(
        source_type_and_keys: list[tuple[str, str]],
        month_day_pairs: list[tuple[int, int]],
) -> list[dict]:
    """Fetch media records for multiple (month, day) pairs in a single batched SQL query."""
    if not source_type_and_keys or not month_day_pairs:
        return []
    conn = get_read_conn()
    or_clauses = []
    params: list = []
    for stype, skey in source_type_and_keys:
        or_clauses.append("(source_type = ? AND source_key = ?)")
        params.extend([stype, skey])
    where_source = " OR ".join(or_clauses)

    day_clauses = []
    for m, d in month_day_pairs:
        day_clauses.append("(cap_month = ? AND cap_day = ?)")
        params.extend([m, d])
    where_days = " OR ".join(day_clauses)

    sql = f"""
        SELECT source_type, source_key, relative_path, size, modified_time, capture_time, capture_source, cap_month, cap_day, cap_year
        FROM media_index
        WHERE ({where_source})
          AND ({where_days})
        ORDER BY capture_time DESC, relative_path ASC
    """
    rows = conn.execute(sql, params).fetchall()
    conn.close()
    return [dict(r) for r in rows]


def get_media_for_year_window(
        source_type_and_keys: list[tuple[str, str]],
        year: int,
        month_day_pairs: list[tuple[int, int]],
) -> list[dict]:
    if not source_type_and_keys or not month_day_pairs:
        return []
    conn = get_read_conn()
    or_clauses = []
    params: list = []
    for stype, skey in source_type_and_keys:
        or_clauses.append("(source_type = ? AND source_key = ?)")
        params.extend([stype, skey])
    where_source = " OR ".join(or_clauses)

    day_clauses = []
    for m, d in month_day_pairs:
        day_clauses.append("(cap_month = ? AND cap_day = ?)")
        params.extend([m, d])
    where_days = " OR ".join(day_clauses)
    params.append(year)

    sql = f"""
        SELECT source_type, source_key, relative_path, size, modified_time, capture_time, capture_source, cap_month, cap_day, cap_year
        FROM media_index
        WHERE ({where_source})
          AND ({where_days})
          AND cap_year = ?
        ORDER BY capture_time DESC, relative_path ASC
    """
    rows = conn.execute(sql, params).fetchall()
    conn.close()
    return [dict(r) for r in rows]


def get_media_for_ymd_list(
        source_type_and_keys: list[tuple[str, str]],
        ymd_list: list[tuple[int, int, int]],
) -> list[dict]:
    """Match exact (year, month, day) triples — correct across year boundaries."""
    if not source_type_and_keys or not ymd_list:
        return []
    conn = get_read_conn()
    or_clauses = []
    params: list = []
    for stype, skey in source_type_and_keys:
        or_clauses.append("(source_type = ? AND source_key = ?)")
        params.extend([stype, skey])
    where_source = " OR ".join(or_clauses)

    day_clauses = []
    for y, m, d in ymd_list:
        day_clauses.append("(cap_year = ? AND cap_month = ? AND cap_day = ?)")
        params.extend([y, m, d])
    where_days = " OR ".join(day_clauses)

    sql = f"""
        SELECT source_type, source_key, relative_path, size, modified_time, capture_time, capture_source, cap_month, cap_day, cap_year
        FROM media_index
        WHERE ({where_source})
          AND ({where_days})
        ORDER BY capture_time DESC, relative_path ASC
    """
    rows = conn.execute(sql, params).fetchall()
    conn.close()
    return [dict(r) for r in rows]


def get_year_wrapped_stats(
        source_type_and_keys: list[tuple[str, str]],
        year: int,
) -> list[dict]:
    if not source_type_and_keys:
        return []
    conn = get_read_conn()
    or_clauses = []
    params: list = []
    for stype, skey in source_type_and_keys:
        or_clauses.append("(source_type = ? AND source_key = ?)")
        params.extend([stype, skey])
    where_source = " OR ".join(or_clauses)
    params.append(year)

    sql = f"""
        SELECT relative_path, size, cap_month
        FROM media_index
        WHERE ({where_source}) AND cap_year = ?
    """
    rows = conn.execute(sql, params).fetchall()
    conn.close()
    return [dict(r) for r in rows]


def get_media_for_year_month(
        source_type_and_keys: list[tuple[str, str]],
        year: int,
        month: int | None,
        limit: int = 20,
        *,
        order: str = "time",
) -> list[dict]:
    """Fetch media for a year (optionally month).

    order=\"time\": chronological (ASC) — used when the caller will subsample evenly.
    order=\"random\": random pool — avoids early-year bias when LIMIT truncates a large year.
    """
    if not source_type_and_keys:
        return []
    conn = get_read_conn()
    or_clauses = []
    params: list = []
    for stype, skey in source_type_and_keys:
        or_clauses.append("(source_type = ? AND source_key = ?)")
        params.extend([stype, skey])
    where_source = " OR ".join(or_clauses)
    params.append(year)

    month_clause = ""
    if month:
        month_clause = "AND cap_month = ?"
        params.append(month)

    order_sql = "ORDER BY RANDOM()" if order == "random" else "ORDER BY capture_time ASC"
    limit_sql = ""
    if limit is not None and limit > 0:
        limit_sql = "LIMIT ?"
        params.append(limit)

    sql = f"""
        SELECT source_type, source_key, relative_path, size, modified_time, capture_time, cap_month, cap_day, cap_year
        FROM media_index
        WHERE ({where_source}) AND cap_year = ? {month_clause}
        {order_sql}
        {limit_sql}
    """
    rows = conn.execute(sql, params).fetchall()
    conn.close()
    return [dict(r) for r in rows]


def get_distinct_cap_years(
        source_type_and_keys: list[tuple[str, str]],
) -> list[int]:
    if not source_type_and_keys:
        return []
    conn = get_read_conn()
    or_clauses = []
    params: list = []
    for stype, skey in source_type_and_keys:
        or_clauses.append("(source_type = ? AND source_key = ?)")
        params.extend([stype, skey])
    where_source = " OR ".join(or_clauses)
    sql = f"""
        SELECT DISTINCT cap_year
        FROM media_index
        WHERE ({where_source}) AND cap_year IS NOT NULL
        ORDER BY cap_year ASC
    """
    rows = conn.execute(sql, params).fetchall()
    conn.close()
    return [int(r["cap_year"]) for r in rows if r["cap_year"] is not None]


def get_quiz_photo_pool(
        source_type_and_keys: list[tuple[str, str]],
        limit: int = 800,
) -> list[dict]:
    if not source_type_and_keys:
        return []
    conn = get_read_conn()
    or_clauses = []
    params: list = []
    for stype, skey in source_type_and_keys:
        or_clauses.append("(source_type = ? AND source_key = ?)")
        params.extend([stype, skey])
    where_source = " OR ".join(or_clauses)
    params.append(max(1, limit))

    # Cap the pool so huge libraries don't load the entire index into RAM.
    sql = f"""
        SELECT source_type, source_key, relative_path, cap_year, capture_time AS cap_time
        FROM media_index
        WHERE ({where_source}) AND cap_year IS NOT NULL
        ORDER BY RANDOM()
        LIMIT ?
    """
    rows = conn.execute(sql, params).fetchall()
    conn.close()
    return [dict(r) for r in rows]


def get_random_media_row(
        source_type_and_keys: list[tuple[str, str]],
        allowed_exts: set[str] | None = None,
        year: int | None = None,
) -> dict | None:
    if not source_type_and_keys:
        return None
    conn = get_read_conn()
    or_clauses = []
    params: list = []
    for stype, skey in source_type_and_keys:
        or_clauses.append("(source_type = ? AND source_key = ?)")
        params.extend([stype, skey])
    where_source = " OR ".join(or_clauses)

    ext_clause = ""
    if allowed_exts:
        # Suffix match via GLOB on lowercased path (avoids matching ".jpg.bak").
        ext_parts = []
        for ext in sorted(allowed_exts):
            ext_parts.append("LOWER(relative_path) GLOB ?")
            params.append(f"*{ext.lower()}")
        ext_clause = f"AND ({' OR '.join(ext_parts)})"

    year_clause = ""
    if year is not None:
        year_clause = "AND cap_year = ?"
        params.append(int(year))

    sql = f"""
        SELECT source_type, source_key, relative_path, size, capture_time, cap_year
        FROM media_index
        WHERE ({where_source})
        {ext_clause}
        {year_clause}
        ORDER BY RANDOM()
        LIMIT 1
    """
    row = conn.execute(sql, params).fetchone()
    conn.close()
    return dict(row) if row else None


def get_random_media_item(source_type: str, source_key: str) -> dict | None:
    """Public alias matching the feature-spec name."""
    return get_random_media_row([(source_type, source_key)])


def get_geotagged_media(
        source_type_and_keys: list[tuple[str, str]],
        limit: int = 5000,
) -> list[dict]:
    if not source_type_and_keys:
        return []
    conn = get_read_conn()
    or_clauses = []
    params: list = []
    for stype, skey in source_type_and_keys:
        or_clauses.append("(source_type = ? AND source_key = ?)")
        params.extend([stype, skey])
    where_source = " OR ".join(or_clauses)
    params.append(max(1, limit))

    sql = f"""
        SELECT source_type, source_key, relative_path, size, capture_time, cap_year, cap_lat, cap_lon
        FROM media_index
        WHERE ({where_source}) AND cap_lat IS NOT NULL AND cap_lon IS NOT NULL
        ORDER BY capture_time DESC
        LIMIT ?
    """
    rows = conn.execute(sql, params).fetchall()
    conn.close()
    return [dict(r) for r in rows]


def prune_media_index(
    source_type: str,
    source_key: str,
    keep_paths: set[str],
    existing_paths: set[str] | None = None,
) -> None:
    conn = get_conn()
    if existing_paths is None:
        rows = conn.execute(
            "SELECT relative_path FROM media_index WHERE source_type = ? AND source_key = ?",
            (source_type, source_key),
        ).fetchall()
        existing_paths = {r["relative_path"] for r in rows}
    to_delete = existing_paths - keep_paths
    if to_delete:
        to_delete_list = list(to_delete)
        chunk_size = 500
        for i in range(0, len(to_delete_list), chunk_size):
            chunk = to_delete_list[i: i + chunk_size]
            placeholders = ",".join(["?"] * len(chunk))
            conn.execute(
                f"DELETE FROM media_index WHERE source_type = ? AND source_key = ? AND relative_path IN ({placeholders})",
                [source_type, source_key] + chunk,
            )
        conn.commit()
    conn.close()


def get_scan_dirs(source_type: str, source_key: str) -> dict[str, int]:
    conn = get_read_conn()
    rows = conn.execute(
        "SELECT dir_relpath, dir_mtime_ns FROM scan_dirs WHERE source_type = ? AND source_key = ?",
        (source_type, source_key),
    ).fetchall()
    conn.close()
    return {r["dir_relpath"]: r["dir_mtime_ns"] for r in rows}


def upsert_scan_dirs(source_type: str, source_key: str, dir_mtimes: dict[str, int]) -> None:
    if not dir_mtimes:
        return
    conn = get_conn()
    now_ts = int(_time.time())
    params = [
        (source_type, source_key, rel, mtime, now_ts)
        for rel, mtime in dir_mtimes.items()
    ]
    conn.executemany(
        """
        INSERT INTO scan_dirs (source_type, source_key, dir_relpath, dir_mtime_ns, updated_at)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(source_type, source_key, dir_relpath) DO UPDATE SET
            dir_mtime_ns = excluded.dir_mtime_ns,
            updated_at = excluded.updated_at
        """,
        params,
    )

    rows = conn.execute(
        "SELECT dir_relpath FROM scan_dirs WHERE source_type = ? AND source_key = ?",
        (source_type, source_key),
    ).fetchall()
    stale = [r["dir_relpath"] for r in rows if r["dir_relpath"] not in dir_mtimes]
    if stale:
        chunk_size = 500
        for i in range(0, len(stale), chunk_size):
            chunk = stale[i:i + chunk_size]
            placeholders = ",".join(["?"] * len(chunk))
            conn.execute(
                f"DELETE FROM scan_dirs WHERE source_type = ? AND source_key = ? AND dir_relpath IN ({placeholders})",
                [source_type, source_key] + chunk,
            )
    conn.commit()
    conn.close()


# ─── Cleanup helpers ───────────────────────────────────────────────────────────

def get_cleaned_paths(source_id: str) -> set[str]:
    conn = get_read_conn()
    rows = conn.execute(
        "SELECT path FROM cleanup_log WHERE source_id = ?",
        (source_id,),
    ).fetchall()
    conn.close()
    return {r["path"] for r in rows}


def get_upload_cache(device_id: str, device_ip: str | None = None) -> dict:
    """Return the server's upload index for a device (path + metadata only, no disk I/O).

    Used by the phone after a reinstall to rebuild its local upload cache in one
    round-trip instead of attempting to upload every already-backed-up file.
    """
    conn = get_read_conn()
    if device_ip:
        rows = conn.execute(
            "SELECT path, modified_time, size, device_id FROM files "
            "WHERE device_id = ? OR (device_id IS NULL AND device_ip = ?)",
            (device_id, device_ip),
        ).fetchall()
    else:
        rows = conn.execute(
            "SELECT path, modified_time, size, device_id FROM files WHERE device_id = ?",
            (device_id,),
        ).fetchall()
    conn.close()

    by_path: dict[str, dict] = {}
    for row in rows:
        path = (row["path"] or "").replace("\\", "/")
        if not path:
            continue
        size = row["size"] or 0
        entry = {
            "path": path,
            "modified_time": row["modified_time"] or 0,
            "size": size,
            "_has_device_id": bool(row["device_id"]),
        }
        existing = by_path.get(path)
        if existing is None or (entry["_has_device_id"] and not existing["_has_device_id"]):
            by_path[path] = entry

    files = []
    total_size = 0
    for entry in by_path.values():
        total_size += entry["size"]
        files.append({
            "path": entry["path"],
            "modified_time": entry["modified_time"],
            "size": entry["size"],
        })
    return {"files": files, "count": len(files), "total_size": total_size}


def get_cleanup_candidates(source_id: str) -> list[dict]:
    """Return backed-up files verified on disk that have not been cleaned yet."""
    from storage import file_exists

    cleaned = get_cleaned_paths(source_id)
    conn = get_read_conn()
    rows = conn.execute(
        "SELECT id, path, size, modified_time FROM files WHERE device_id = ?",
        (source_id,),
    ).fetchall()
    capture_rows = conn.execute(
        """
        SELECT relative_path, capture_time
        FROM media_index
        WHERE source_type = 'phone' AND source_key = ?
        """,
        (source_id,),
    ).fetchall()
    conn.close()

    capture_map = {r["relative_path"]: r["capture_time"] for r in capture_rows}
    candidates = []
    for row in rows:
        path = row["path"]
        if path in cleaned:
            continue
        size = row["size"]
        modified_time = row["modified_time"]
        if not is_uploaded_compatible(path, size, modified_time, device_id=source_id):
            continue
        if not file_exists(path, size, device_id=source_id):
            continue
        capture_time = capture_map.get(path)
        if capture_time is None:
            capture_time = modified_time
        candidates.append({
            "file_id": row["id"],
            "path": path,
            "size": size,
            "capture_time": capture_time,
        })
    return candidates


def log_cleanup_deletions(source_id: str, items: list[dict]) -> dict:
    """Record client-reported deletions. Returns per-file results + total bytes."""
    conn = get_conn()
    now_ts = int(_time.time())
    results = []
    total_freed = 0

    for item in items:
        path = (item.get("path") or item.get("relative_path") or "").strip()
        if not path:
            results.append({"path": "", "success": False, "error": "Missing path"})
            continue

        size = int(item.get("size") or item.get("size_bytes") or 0)
        file_id = item.get("file_id")

        if not file_id:
            row = conn.execute(
                "SELECT id FROM files WHERE device_id = ? AND path = ?",
                (source_id, path),
            ).fetchone()
            file_id = row["id"] if row else None

        existing = conn.execute(
            "SELECT 1 FROM cleanup_log WHERE source_id = ? AND path = ?",
            (source_id, path),
        ).fetchone()
        if existing:
            results.append({"path": path, "success": True, "already_logged": True})
            continue

        try:
            conn.execute(
                """
                INSERT INTO cleanup_log (file_id, source_id, path, size_bytes, deleted_at)
                VALUES (?, ?, ?, ?, ?)
                """,
                (file_id, source_id, path, size, now_ts),
            )
            total_freed += size
            results.append({"path": path, "success": True})
        except Exception as exc:
            results.append({"path": path, "success": False, "error": str(exc)})

    conn.commit()
    conn.close()
    return {"results": results, "total_bytes_freed": total_freed}


# ─── Trips helpers ─────────────────────────────────────────────────────────────

def get_trips(source_id: str) -> list[dict]:
    """Return all trip records for source_id sorted by start_time DESC, with cover details."""
    conn = get_read_conn()
    rows = conn.execute(
        """
        SELECT t.id, t.source_id, t.title, t.start_time, t.end_time,
               t.center_lat, t.center_lon, t.media_count, t.cover_media_id,
               t.created_at, t.updated_at,
               mi.relative_path AS cover_path, mi.source_type AS cover_source_type,
               mi.source_key AS cover_source_key
        FROM trips t
        LEFT JOIN media_index mi ON t.cover_media_id = mi.id
        WHERE t.source_id = ?
        ORDER BY t.start_time DESC
        """,
        (source_id,),
    ).fetchall()

    video_exts = {".mp4", ".mov", ".avi", ".mkv", ".webm", ".3gp", ".m4v", ".wmv"}
    media_counts = {}
    counts_rows = conn.execute(
        """
        SELECT tm.trip_id, mi.relative_path
        FROM trip_media tm
        JOIN media_index mi ON tm.media_id = mi.id
        WHERE tm.trip_id IN (SELECT id FROM trips WHERE source_id = ?)
        """,
        (source_id,),
    ).fetchall()
    for cr in counts_rows:
        tid = cr["trip_id"]
        path = (cr["relative_path"] or "").lower()
        ext = ("." + path.rsplit(".", 1)[-1]) if "." in path else ""
        is_vid = ext in video_exts
        if tid not in media_counts:
            media_counts[tid] = [0, 0]  # [photo_count, video_count]
        if is_vid:
            media_counts[tid][1] += 1
        else:
            media_counts[tid][0] += 1

    conn.close()

    trips = []
    for r in rows:
        cover_path = r["cover_path"]
        ext = ("." + cover_path.rsplit(".", 1)[-1].lower()) if cover_path and "." in cover_path else ""
        cover_obj = None
        if cover_path:
            cover_obj = {
                "id": r["cover_media_id"],
                "relative_path": cover_path,
                "source_type": r["cover_source_type"] or "phone",
                "source_id": r["cover_source_key"] or source_id,
                "is_video": ext in video_exts,
            }
        p_cnt, v_cnt = media_counts.get(r["id"], (r["media_count"], 0))
        trips.append({
            "id": r["id"],
            "source_id": r["source_id"],
            "title": r["title"],
            "start_time": r["start_time"],
            "end_time": r["end_time"],
            "center_lat": r["center_lat"],
            "center_lon": r["center_lon"],
            "media_count": r["media_count"],
            "photo_count": p_cnt,
            "video_count": v_cnt,
            "cover_media_id": r["cover_media_id"],
            "cover": cover_obj,
            "created_at": r["created_at"],
            "updated_at": r["updated_at"],
        })
    return trips


def get_trip_media(trip_id: int) -> tuple[dict | None, list[dict]]:
    """Return the trip metadata and list of media items in the trip."""
    conn = get_read_conn()
    trip_row = conn.execute(
        """
        SELECT id, source_id, title, start_time, end_time,
               center_lat, center_lon, media_count, cover_media_id,
               created_at, updated_at
        FROM trips WHERE id = ?
        """,
        (trip_id,),
    ).fetchone()

    if not trip_row:
        conn.close()
        return None, []

    trip = dict(trip_row)
    media_rows = conn.execute(
        """
        SELECT mi.id, mi.source_type, mi.source_key, mi.relative_path, mi.size,
               mi.modified_time, mi.capture_time, mi.cap_lat, mi.cap_lon, mi.cap_year
        FROM trip_media tm
        JOIN media_index mi ON tm.media_id = mi.id
        WHERE tm.trip_id = ?
        ORDER BY mi.capture_time ASC, mi.relative_path ASC
        """,
        (trip_id,),
    ).fetchall()
    conn.close()

    video_exts = {".mp4", ".mov", ".avi", ".mkv", ".webm", ".3gp", ".m4v", ".wmv"}
    media_items = []
    for r in media_rows:
        path = r["relative_path"]
        ext = ("." + path.rsplit(".", 1)[-1].lower()) if path and "." in path else ""
        media_items.append({
            "id": r["id"],
            "source_type": r["source_type"],
            "source_id": r["source_key"],
            "relative_path": r["relative_path"],
            "size": r["size"],
            "modified_time": r["modified_time"],
            "capture_time": r["capture_time"],
            "cap_lat": r["cap_lat"],
            "cap_lon": r["cap_lon"],
            "cap_year": r["cap_year"],
            "is_video": ext in video_exts,
        })

    return trip, media_items


def _haversine_distance_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    import math
    r = 6371.0  # Earth radius in kilometers
    dlat = math.radians(lat2 - lat1)
    dlon = math.radians(lon2 - lon1)
    a = (
        math.sin(dlat / 2) ** 2
        + math.cos(math.radians(lat1)) * math.cos(math.radians(lat2)) * math.sin(dlon / 2) ** 2
    )
    c = 2 * math.atan2(math.sqrt(a), math.sqrt(1 - a))
    return r * c


def save_trip_clusters(source_id: str, clusters: list[dict]) -> None:
    """
    Idempotently persist trip clusters for a source_id.
    Merges/updates existing trips if they match by time window and proximity,
    inserts new trips, and removes trips that no longer qualify.
    """
    conn = get_conn()
    now_ts = int(_time.time())

    # Get existing trips for this source_id
    existing_rows = conn.execute(
        "SELECT id, title, start_time, end_time, center_lat, center_lon FROM trips WHERE source_id = ?",
        (source_id,),
    ).fetchall()
    existing_trips = [dict(r) for r in existing_rows]

    matched_existing_ids = set()

    for c in clusters:
        title = c["title"]
        start_time = c["start_time"]
        end_time = c["end_time"]
        center_lat = c["center_lat"]
        center_lon = c["center_lon"]
        media_count = c["media_count"]
        cover_media_id = c.get("cover_media_id")
        media_ids = c.get("media_ids", [])

        # Look for matching existing trip: overlapping time within 48h and center within 35km
        matched_id = None
        for et in existing_trips:
            if et["id"] in matched_existing_ids:
                continue
            time_overlap = (start_time <= et["end_time"] + 172800) and (end_time >= et["start_time"] - 172800)
            if time_overlap:
                dist = _haversine_distance_km(center_lat, center_lon, et["center_lat"], et["center_lon"])
                if dist <= 35.0:
                    matched_id = et["id"]
                    matched_existing_ids.add(matched_id)
                    break

        if matched_id:
            # Update existing trip
            conn.execute(
                """
                UPDATE trips SET
                    title = ?,
                    start_time = ?,
                    end_time = ?,
                    center_lat = ?,
                    center_lon = ?,
                    media_count = ?,
                    cover_media_id = ?,
                    updated_at = ?
                WHERE id = ?
                """,
                (title, start_time, end_time, center_lat, center_lon, media_count, cover_media_id, now_ts, matched_id),
            )
            trip_id = matched_id
        else:
            # Insert new trip
            cur = conn.execute(
                """
                INSERT INTO trips (source_id, title, start_time, end_time, center_lat, center_lon,
                                   media_count, cover_media_id, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (source_id, title, start_time, end_time, center_lat, center_lon, media_count, cover_media_id, now_ts, now_ts),
            )
            trip_id = cur.lastrowid

        # Replace junction rows for trip_id
        conn.execute("DELETE FROM trip_media WHERE trip_id = ?", (trip_id,))
        if media_ids:
            trip_media_params = [(trip_id, mid) for mid in media_ids]
            conn.executemany(
                "INSERT OR IGNORE INTO trip_media (trip_id, media_id) VALUES (?, ?)",
                trip_media_params,
            )

    # Delete trips that no longer exist/qualify
    stale_ids = [et["id"] for et in existing_trips if et["id"] not in matched_existing_ids]
    if stale_ids:
        placeholders = ",".join(["?"] * len(stale_ids))
        conn.execute(f"DELETE FROM trip_media WHERE trip_id IN ({placeholders})", stale_ids)
        conn.execute(f"DELETE FROM trips WHERE id IN ({placeholders})", stale_ids)

    conn.commit()
    conn.close()


# ─── Reactions helpers ─────────────────────────────────────────────────────────

ALLOWED_REACTION_EMOJIS = frozenset({"❤️", "😂", "😮", "👍"})


def _normalize_reaction_emoji(emoji: str) -> str:
    cleaned = (emoji or "").strip()
    if cleaned == "❤":
        return "❤️"
    return cleaned


def toggle_reaction(media_id: int, source_id: str, emoji: str, scope: str = "post") -> dict:
    """Toggle a reaction on/off. Return status ('added'|'removed'), counts and user reactions."""
    scope = (scope or "post").strip().lower()
    if scope not in ("post", "reel"):
        scope = "post"

    if scope == "reel":
        emoji = "❤️"
    else:
        emoji = _normalize_reaction_emoji(emoji)
        if emoji not in ALLOWED_REACTION_EMOJIS:
            raise ValueError("Unsupported reaction emoji")

    conn = get_conn()
    now_ts = int(_time.time())

    # Check if already exists
    existing = conn.execute(
        "SELECT id FROM reactions WHERE media_id = ? AND source_id = ? AND emoji = ? AND scope = ?",
        (media_id, source_id, emoji, scope),
    ).fetchone()

    if existing:
        conn.execute(
            "DELETE FROM reactions WHERE id = ?",
            (existing["id"],),
        )
        status = "removed"
    else:
        # If reel, remove any previous reaction by this user on this reel so user only has 1 react
        if scope == "reel":
            conn.execute(
                "DELETE FROM reactions WHERE media_id = ? AND source_id = ? AND scope = 'reel'",
                (media_id, source_id),
            )
        conn.execute(
            "INSERT OR IGNORE INTO reactions (media_id, source_id, emoji, created_at, scope) VALUES (?, ?, ?, ?, ?)",
            (media_id, source_id, emoji, now_ts, scope),
        )
        status = "added"

    conn.commit()

    # Get updated counts for media_id in this scope
    counts_rows = conn.execute(
        "SELECT emoji, COUNT(*) AS c FROM reactions WHERE media_id = ? AND scope = ? GROUP BY emoji",
        (media_id, scope),
    ).fetchall()
    counts = {r["emoji"]: r["c"] for r in counts_rows}

    # Get user reactions in this scope
    user_rows = conn.execute(
        "SELECT emoji FROM reactions WHERE media_id = ? AND source_id = ? AND scope = ?",
        (media_id, source_id, scope),
    ).fetchall()
    user_reactions = [r["emoji"] for r in user_rows]

    conn.close()
    return {
        "status": status,
        "action": status,
        "media_id": media_id,
        "emoji": emoji,
        "scope": scope,
        "counts": counts,
        "user_reactions": user_reactions,
    }


def get_media_reactions(media_id: int, scope: str = "post") -> dict:
    """Return full reaction list and counts for a media item, with reactor display names."""
    scope = (scope or "post").strip().lower()
    conn = get_read_conn()
    rows = conn.execute(
        """
        SELECT r.id, r.media_id, r.source_id, r.emoji, r.created_at,
               d.device_name AS device_name, d.username AS username
        FROM reactions r
        LEFT JOIN devices d ON d.device_id = r.source_id
        WHERE r.media_id = ? AND r.scope = ?
        ORDER BY r.created_at ASC
        """,
        (media_id, scope),
    ).fetchall()
    conn.close()

    reactions = [dict(r) for r in rows]
    counts: dict[str, int] = {}
    for r in reactions:
        counts[r["emoji"]] = counts.get(r["emoji"], 0) + 1

    return {
        "media_id": media_id,
        "reactions": reactions,
        "counts": counts,
    }


def get_reactions_for_media_ids(
    media_ids: list[int], current_source_id: str | None = None, scope: str = "post"
) -> tuple[dict[int, dict[str, int]], dict[int, list[str]]]:
    """Bulk fetch reaction counts and current user reactions for a list of media IDs."""
    if not media_ids:
        return {}, {}

    scope = (scope or "post").strip().lower()
    conn = get_read_conn()
    counts_map: dict[int, dict[str, int]] = {}
    user_map: dict[int, list[str]] = {}

    chunk_size = 500
    for i in range(0, len(media_ids), chunk_size):
        chunk = media_ids[i:i + chunk_size]
        placeholders = ",".join(["?"] * len(chunk))

        # Fetch counts
        rows = conn.execute(
            f"SELECT media_id, emoji, COUNT(*) AS c FROM reactions WHERE media_id IN ({placeholders}) AND scope = ? GROUP BY media_id, emoji",
            chunk + [scope],
        ).fetchall()
        for r in rows:
            mid = r["media_id"]
            counts_map.setdefault(mid, {})[r["emoji"]] = r["c"]

        # Fetch current user reactions if source_id provided
        if current_source_id:
            u_rows = conn.execute(
                f"SELECT media_id, emoji FROM reactions WHERE media_id IN ({placeholders}) AND source_id = ? AND scope = ?",
                chunk + [current_source_id, scope],
            ).fetchall()
            for r in u_rows:
                mid = r["media_id"]
                user_map.setdefault(mid, []).append(r["emoji"])

    conn.close()
    return counts_map, user_map


def get_or_create_media_id(
    source_type: str,
    source_key: str,
    relative_path: str,
    size: int = 0,
    modified_time: int = 0,
) -> int:
    """Return media_index.id for the given file, inserting a row if it doesn't exist."""
    conn = get_conn()
    row = conn.execute(
        "SELECT id FROM media_index WHERE source_type = ? AND source_key = ? AND relative_path = ?",
        (source_type, source_key, relative_path),
    ).fetchone()
    if row:
        mid = row["id"]
        conn.close()
        return mid

    now_ts = int(_time.time())
    cur = conn.execute(
        """
        INSERT INTO media_index (source_type, source_key, relative_path, size, modified_time, indexed_at)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(source_type, source_key, relative_path) DO NOTHING
        """,
        (source_type, source_key, relative_path, size, modified_time, now_ts),
    )
    conn.commit()
    if cur.rowcount == 1 and cur.lastrowid:
        mid = cur.lastrowid
        conn.close()
        return mid

    row2 = conn.execute(
        "SELECT id FROM media_index WHERE source_type = ? AND source_key = ? AND relative_path = ?",
        (source_type, source_key, relative_path),
    ).fetchone()
    conn.close()
    return row2["id"] if row2 else 0


# ─── Geocode Cache helpers ─────────────────────────────────────────────────────

def get_cached_geocode(lat: float, lon: float) -> str | None:
    lat_round = round(float(lat), 2)
    lon_round = round(float(lon), 2)
    conn = get_read_conn()
    row = conn.execute(
        "SELECT place_name FROM geocode_cache WHERE lat_round = ? AND lon_round = ?",
        (lat_round, lon_round),
    ).fetchone()
    conn.close()
    return row["place_name"] if row else None


def save_cached_geocode(lat: float, lon: float, place_name: str) -> None:
    lat_round = round(float(lat), 2)
    lon_round = round(float(lon), 2)
    conn = get_conn()
    conn.execute(
        "INSERT OR REPLACE INTO geocode_cache (lat_round, lon_round, place_name) VALUES (?, ?, ?)",
        (lat_round, lon_round, place_name),
    )
    conn.commit()
    conn.close()


# ─── Comments helpers ──────────────────────────────────────────────────────────

MAX_COMMENT_LENGTH = 2000


def add_comment(
    media_id: int,
    source_id: str,
    text: str,
    scope: str = "post",
    parent_comment_id: int | None = None,
) -> dict:
    """Insert a comment on a media item and return it with the commenter's device_name and display_name."""
    scope = (scope or "post").strip().lower()
    now_ts = int(_time.time())
    conn = get_conn()
    cur = conn.execute(
        "INSERT INTO comments (media_id, source_id, text, created_at, scope, parent_comment_id) VALUES (?, ?, ?, ?, ?, ?)",
        (media_id, source_id, text, now_ts, scope, parent_comment_id),
    )
    conn.commit()
    cid = cur.lastrowid
    row = conn.execute(
        "SELECT device_name, username FROM devices WHERE device_id = ? LIMIT 1",
        (source_id,),
    ).fetchone()
    conn.close()
    device_name = row["device_name"] if row else None
    username = row["username"] if row else None
    display_name = format_device_display_name(
        username=username,
        device_name=device_name,
        device_id=source_id,
        fallback=source_id or "Unknown device",
    )
    return {
        "id": cid,
        "media_id": media_id,
        "source_id": source_id,
        "device_name": device_name,
        "username": username,
        "display_name": display_name,
        "text": text,
        "created_at": now_ts,
        "scope": scope,
        "parent_comment_id": parent_comment_id,
    }


def get_comment_by_id(comment_id: int) -> dict | None:
    """Fetch a single comment row by ID (used to validate reply parents)."""
    conn = get_read_conn()
    row = conn.execute(
        "SELECT id, media_id, source_id, text, created_at, scope, parent_comment_id FROM comments WHERE id = ? LIMIT 1",
        (comment_id,),
    ).fetchone()
    conn.close()
    return dict(row) if row else None


def get_comments_for_media(media_id: int, scope: str = "post") -> list[dict]:
    """Return all comments for a media item, oldest first, with commenter device_name."""
    scope = (scope or "post").strip().lower()
    conn = get_read_conn()
    rows = conn.execute(
        """
        SELECT c.id, c.media_id, c.source_id, c.text, c.created_at, c.parent_comment_id,
               d.device_name AS device_name, d.username AS username
        FROM comments c
        LEFT JOIN devices d ON d.device_id = c.source_id
        WHERE c.media_id = ? AND c.scope = ?
        ORDER BY c.created_at ASC, c.id ASC
        """,
        (media_id, scope),
    ).fetchall()
    conn.close()
    return [dict(r) for r in rows]


def get_comment_counts_for_media_ids(media_ids: list[int], scope: str = "post") -> dict[int, int]:
    """Bulk fetch comment counts for a list of media IDs (chunked to stay under SQLite's param cap)."""
    if not media_ids:
        return {}
    scope = (scope or "post").strip().lower()
    conn = get_read_conn()
    counts: dict[int, int] = {}
    chunk_size = 500
    for i in range(0, len(media_ids), chunk_size):
        chunk = media_ids[i:i + chunk_size]
        placeholders = ",".join(["?"] * len(chunk))
        rows = conn.execute(
            f"SELECT media_id, COUNT(*) AS c FROM comments WHERE media_id IN ({placeholders}) AND scope = ? GROUP BY media_id",
            chunk + [scope],
        ).fetchall()
        for r in rows:
            counts[r["media_id"]] = r["c"]
    conn.close()
    return counts


def is_media_or_post_creator(media_id: int, device_id: str | None) -> bool:
    """Return True if device_id created the post or owns the media item."""
    if not device_id:
        return False
    conn = get_read_conn()
    # Check device_shares (shared_by_device_id)
    row = conn.execute(
        "SELECT 1 FROM device_shares WHERE media_id = ? AND shared_by_device_id = ? LIMIT 1",
        (media_id, device_id),
    ).fetchone()
    if row:
        conn.close()
        return True
    # Check media_index (source_type = 'device', source_key = device_id)
    row = conn.execute(
        "SELECT 1 FROM media_index WHERE id = ? AND source_type = 'device' AND source_key = ? LIMIT 1",
        (media_id, device_id),
    ).fetchone()
    conn.close()
    return bool(row)


def delete_comment(comment_id: int, source_id: str) -> bool:
    """Delete a comment if source_id is its author OR the creator of the post/media."""
    conn = get_conn()
    row = conn.execute(
        "SELECT media_id, source_id FROM comments WHERE id = ?",
        (comment_id,),
    ).fetchone()
    if not row:
        conn.close()
        return False
    media_id = row["media_id"]
    author_id = row["source_id"]
    if author_id != source_id:
        is_creator = False
        if conn.execute("SELECT 1 FROM device_shares WHERE media_id = ? AND shared_by_device_id = ? LIMIT 1", (media_id, source_id)).fetchone():
            is_creator = True
        elif conn.execute("SELECT 1 FROM media_index WHERE id = ? AND source_type = 'device' AND source_key = ? LIMIT 1", (media_id, source_id)).fetchone():
            is_creator = True
        if not is_creator:
            conn.close()
            return False

    cur = conn.execute("DELETE FROM comments WHERE id = ?", (comment_id,))
    conn.commit()
    conn.close()
    return cur.rowcount > 0


# ─── Device-to-device sharing helpers ──────────────────────────────────────────

DESKTOP_SHARE_DEVICE_ID = "desktop-server"


def get_share_target_devices(exclude_device_id: str | None = None) -> list[dict]:
    """Return accepted devices as share targets. SAFE FIELDS ONLY — never expose token."""
    conn = get_read_conn()
    if exclude_device_id:
        rows = conn.execute(
            """
            SELECT device_id, device_name, device_model, username
            FROM devices
            WHERE status = 'accepted' AND device_id IS NOT NULL
              AND device_id != ? AND device_id != ?
            ORDER BY last_seen DESC
            """,
            (exclude_device_id, DESKTOP_SHARE_DEVICE_ID),
        ).fetchall()
    else:
        rows = conn.execute(
            """
            SELECT device_id, device_name, device_model, username
            FROM devices
            WHERE status = 'accepted' AND device_id IS NOT NULL
              AND device_id != ?
            ORDER BY last_seen DESC
            """,
            (DESKTOP_SHARE_DEVICE_ID,),
        ).fetchall()
    conn.close()
    return [dict(r) for r in rows]


def _cleanup_persisted_share_files(share_ids: list[int]) -> None:
    """Delete on-disk copies for persisted share types (rewind reels, quiz cards, direct posts)."""
    if not share_ids:
        return
    conn = get_conn()
    placeholders = ",".join("?" * len(share_ids))
    rows = conn.execute(
        f"SELECT relative_path FROM device_shares WHERE id IN ({placeholders}) AND source_type IN ('rewind_shared', 'quiz_shared', 'direct_post_shared')",
        share_ids,
    ).fetchall()
    conn.close()
    for r in rows:
        path = r["relative_path"]
        if not path or not os.path.isfile(path):
            continue
        try:
            os.remove(path)
        except OSError:
            pass


def _cleanup_rewind_shared_files(share_ids: list[int]) -> None:
    """Backward-compatible alias for persisted share file cleanup."""
    _cleanup_persisted_share_files(share_ids)


def _cleanup_quiz_group_metadata(group_id: str) -> None:
    """Delete stored quiz-result JSON for a share group (best-effort)."""
    from config import SHARED_QUIZ_DIR

    meta_path = os.path.join(SHARED_QUIZ_DIR, f"{group_id}.json")
    try:
        os.remove(meta_path)
    except OSError:
        pass


def _cleanup_orphaned_media(media_ids: list[int]) -> None:
    """Delete reactions/comments for media_ids no longer referenced by any
    remaining device_shares row. media_id is a shared identity (feed + library),
    so a reaction/comment thread must only be removed once nothing still points
    at it. Must be called AFTER the owning device_shares row(s) are deleted.
    """
    unique_ids = sorted({m for m in media_ids if m is not None})
    if not unique_ids:
        return
    conn = get_conn()
    placeholders = ",".join("?" * len(unique_ids))
    still_used = {
        r["media_id"]
        for r in conn.execute(
            f"SELECT DISTINCT media_id FROM device_shares WHERE media_id IN ({placeholders})",
            unique_ids,
        ).fetchall()
    }
    orphaned = [mid for mid in unique_ids if mid not in still_used]
    if orphaned:
        o_placeholders = ",".join("?" * len(orphaned))
        conn.execute(f"DELETE FROM reactions WHERE media_id IN ({o_placeholders})", orphaned)
        conn.execute(f"DELETE FROM comments WHERE media_id IN ({o_placeholders})", orphaned)
    conn.commit()
    conn.close()


def create_device_share(
    shared_by_device_id: str,
    target_device_ids: list[str],
    caption: str | None,
    items: list[dict],
    post_kind: str | None = None,
    post_title: str | None = None,
    group_id: str | None = None,
) -> dict:
    """Create one share row per item, grouped under a single share_group_id.

    Each item is a dict with source_type, source_key, relative_path, size, modified_time.
    media_id is minted via get_or_create_media_id so feed + library share one identity.
    All items in one call share the same group_id UUID, making them appear as one post.
    """
    import uuid as _uuid

    items = [
        it for it in (items or [])
        if it.get("source_type") and it.get("source_key") and it.get("relative_path")
    ]
    targets = [t for t in (target_device_ids or []) if t and t != shared_by_device_id]
    if not items or not targets:
        return {"ok": False, "count": 0}

    conn = get_conn()
    now_ts = int(_time.time())
    cap = (caption or "").strip() or None

    # One group per share call (caller may supply a pre-generated id).
    if not group_id:
        group_id = str(_uuid.uuid4())
    kind = (post_kind or "").strip() or None
    title = (post_title or "").strip() or None
    conn.execute(
        "INSERT INTO device_share_groups (id, caption, shared_by_device_id, created_at, post_kind, post_title) VALUES (?, ?, ?, ?, ?, ?)",
        (group_id, cap, shared_by_device_id, now_ts, kind, title),
    )

    count = 0
    for it in items:
        source_type = it["source_type"]
        source_key = it["source_key"]
        relative_path = it["relative_path"]
        size = int(it.get("size") or 0)
        modified_time = int(it.get("modified_time") or 0)

        media_id = get_or_create_media_id(source_type, source_key, relative_path, size, modified_time)
        cur = conn.execute(
            """
            INSERT INTO device_shares
                (media_id, source_type, source_key, relative_path, size, modified_time,
                 caption, shared_by_device_id, created_at, share_group_id)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (media_id, source_type, source_key, relative_path, size, modified_time,
             cap, shared_by_device_id, now_ts, group_id),
        )
        share_id = cur.lastrowid
        conn.executemany(
            "INSERT OR IGNORE INTO device_share_targets (share_id, target_device_id) VALUES (?, ?)",
            [(share_id, t) for t in targets],
        )
        count += 1
    conn.commit()
    conn.close()
    return {"ok": True, "count": count, "group_id": group_id}


def edit_device_share_group_caption(group_id: str, requesting_device_id: str, caption: str | None) -> bool:
    conn = get_conn()
    row = conn.execute(
        "SELECT shared_by_device_id FROM device_share_groups WHERE id = ?",
        (group_id,),
    ).fetchone()
    if not row or row["shared_by_device_id"] != requesting_device_id:
        conn.close()
        return False
    cap = (caption or "").strip() or None
    conn.execute("UPDATE device_share_groups SET caption = ? WHERE id = ?", (cap, group_id))
    conn.execute("UPDATE device_shares SET caption = ? WHERE share_group_id = ?", (cap, group_id))
    conn.commit()
    conn.close()
    return True


def get_device_shares_for_target(target_device_id: str) -> list[dict]:
    """Return device-to-device shares delivered to a device, newest first, with group info."""
    conn = get_read_conn()
    rows = conn.execute(
        """
        SELECT ds.id AS share_id, ds.media_id, ds.source_type, ds.source_key,
               ds.relative_path, ds.size, ds.modified_time, ds.caption,
               ds.shared_by_device_id, ds.created_at, ds.share_group_id,
               ds.original_shared_by_device_id, ds.repost_of_share_id,
               d.device_name AS shared_by_name, d.username AS shared_by_username,
               d.device_model AS shared_by_model,
               orig_d.device_name AS orig_shared_by_name, orig_d.username AS orig_shared_by_username,
               COALESCE(dsg.caption, ds.caption) AS group_caption,
               dsg.post_kind AS post_kind, dsg.post_title AS post_title,
               t.seen AS seen
        FROM device_share_targets t
        JOIN device_shares ds ON ds.id = t.share_id
        LEFT JOIN devices d ON d.device_id = ds.shared_by_device_id
        LEFT JOIN devices orig_d ON orig_d.device_id = ds.original_shared_by_device_id
        LEFT JOIN device_share_groups dsg ON dsg.id = ds.share_group_id
        WHERE t.target_device_id = ?
          AND COALESCE(ds.is_library_reel, 0) = 0
        ORDER BY ds.created_at DESC, ds.id ASC
        """,
        (target_device_id,),
    ).fetchall()
    conn.close()
    return [dict(r) for r in rows]


def bulk_get_or_create_library_reel_shares(candidates: list[dict]) -> list[dict]:
    """Bulk materialize private library reel shares for candidate media.
    Uses batch queries and a single transaction to eliminate SQLite write-lock contention.
    """
    if not candidates:
        return []

    # 1. First attempt to read existing library shares using read connection
    read_conn = get_read_conn()
    results: list[dict | None] = [None] * len(candidates)
    missing_indices: list[int] = []
    try:
        for idx, c in enumerate(candidates):
            st = c.get("source_type") or ""
            sk = c.get("source_key") or ""
            rp = c.get("path") or c.get("relative_path") or ""
            row = read_conn.execute(
                """
                SELECT id AS share_id, media_id, created_at
                FROM device_shares
                WHERE is_library_reel = 1
                  AND source_type = ? AND source_key = ? AND relative_path = ?
                """,
                (st, sk, rp),
            ).fetchone()
            if row:
                results[idx] = {**c, "share_id": row["share_id"], "media_id": row["media_id"], "created_at": row["created_at"]}
            else:
                missing_indices.append(idx)
    finally:
        read_conn.close()

    # 2. If all already exist (fast path), return immediately without touching write locks
    if not missing_indices:
        return [r for r in results if r is not None]

    # 3. For missing ones, acquire write conn and insert in a single transaction
    write_conn = get_conn()
    try:
        now_ts = int(_time.time())
        for idx in missing_indices:
            c = candidates[idx]
            st = c.get("source_type") or ""
            sk = c.get("source_key") or ""
            rp = c.get("path") or c.get("relative_path") or ""
            sz = int(c.get("size") or 0)
            mt = int(c.get("modified_time") or 0)
            created_at = mt or now_ts

            # get or create media_id
            mid_row = write_conn.execute(
                "SELECT id FROM media_index WHERE source_type = ? AND source_key = ? AND relative_path = ?",
                (st, sk, rp),
            ).fetchone()
            if mid_row:
                media_id = mid_row["id"]
            else:
                cur = write_conn.execute(
                    """
                    INSERT INTO media_index (source_type, source_key, relative_path, size, modified_time, indexed_at)
                    VALUES (?, ?, ?, ?, ?, ?)
                    ON CONFLICT(source_type, source_key, relative_path) DO NOTHING
                    """,
                    (st, sk, rp, sz, mt, now_ts),
                )
                if cur.rowcount == 1 and cur.lastrowid:
                    media_id = cur.lastrowid
                else:
                    m2 = write_conn.execute(
                        "SELECT id FROM media_index WHERE source_type = ? AND source_key = ? AND relative_path = ?",
                        (st, sk, rp),
                    ).fetchone()
                    media_id = m2["id"] if m2 else 0

            # insert into device_shares
            try:
                cur_s = write_conn.execute(
                    """
                    INSERT INTO device_shares
                        (media_id, source_type, source_key, relative_path, size, modified_time,
                         shared_by_device_id, created_at, is_library_reel)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)
                    """,
                    (media_id, st, sk, rp, sz, mt, f"library:{st}:{sk}", created_at),
                )
                results[idx] = {**c, "share_id": cur_s.lastrowid, "media_id": media_id, "created_at": created_at}
            except sqlite3.IntegrityError:
                ex = write_conn.execute(
                    """
                    SELECT id AS share_id, media_id, created_at FROM device_shares
                    WHERE is_library_reel = 1
                      AND source_type = ? AND source_key = ? AND relative_path = ?
                    """,
                    (st, sk, rp),
                ).fetchone()
                if ex:
                    results[idx] = {**c, "share_id": ex["share_id"], "media_id": ex["media_id"], "created_at": ex["created_at"]}
                else:
                    results[idx] = {**c, "share_id": 0, "media_id": media_id, "created_at": created_at}

        write_conn.commit()
    except Exception:
        try:
            write_conn.rollback()
        except Exception:
            pass
        raise
    finally:
        write_conn.close()
    return [r for r in results if r is not None]


def get_or_create_library_reel_share(
    source_type: str,
    source_key: str,
    relative_path: str,
    size: int = 0,
    modified_time: int = 0,
) -> dict:
    """Materialize a private, non-feed share used by the Shared and Backups reel shelf.

    A distinct source type is supplied by the caller (``reel_backup`` or
    ``reel_shared``), which gives catalogue media independent media IDs and
    therefore independent reactions/comments from an identically located
    normal-feed post.
    """
    media_id = get_or_create_media_id(source_type, source_key, relative_path, size, modified_time)
    conn = get_conn()
    row = conn.execute(
        """
        SELECT id AS share_id, media_id, created_at
        FROM device_shares
        WHERE is_library_reel = 1
          AND source_type = ? AND source_key = ? AND relative_path = ?
        """,
        (source_type, source_key, relative_path),
    ).fetchone()
    if row:
        conn.close()
        return dict(row)

    created_at = int(modified_time or _time.time())
    try:
        cur = conn.execute(
            """
            INSERT INTO device_shares
                (media_id, source_type, source_key, relative_path, size, modified_time,
                 shared_by_device_id, created_at, is_library_reel)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)
            """,
            (
                media_id, source_type, source_key, relative_path, int(size or 0),
                int(modified_time or 0), f"library:{source_type}:{source_key}", created_at,
            ),
        )
        conn.commit()
        share_id = cur.lastrowid
    except sqlite3.IntegrityError:
        # Simultaneous refreshes can race to materialize the same catalogue row.
        # The partial unique index decides the winner; both callers use it.
        conn.rollback()
        existing = conn.execute(
            """
            SELECT id AS share_id, media_id, created_at FROM device_shares
            WHERE is_library_reel = 1
              AND source_type = ? AND source_key = ? AND relative_path = ?
            """,
            (source_type, source_key, relative_path),
        ).fetchone()
        if not existing:
            conn.close()
            raise
        result = dict(existing)
        conn.close()
        return result
    conn.close()
    return {"share_id": share_id, "media_id": media_id, "created_at": created_at}


def get_device_shares_by_sharer(sharer_device_id: str) -> list[dict]:
    """Return device-to-device shares sent BY this device, newest first, with group info."""
    conn = get_read_conn()
    rows = conn.execute(
        """
        SELECT ds.id AS share_id, ds.media_id, ds.source_type, ds.source_key,
               ds.relative_path, ds.size, ds.modified_time, ds.caption,
               ds.shared_by_device_id, ds.created_at, ds.share_group_id,
               ds.original_shared_by_device_id, ds.repost_of_share_id,
               d.device_name AS shared_by_name, d.username AS shared_by_username,
               d.device_model AS shared_by_model,
               orig_d.device_name AS orig_shared_by_name, orig_d.username AS orig_shared_by_username,
               COALESCE(dsg.caption, ds.caption) AS group_caption,
               dsg.post_kind AS post_kind, dsg.post_title AS post_title,
               1 AS seen
        FROM device_shares ds
        LEFT JOIN devices d ON d.device_id = ds.shared_by_device_id
        LEFT JOIN devices orig_d ON orig_d.device_id = ds.original_shared_by_device_id
        LEFT JOIN device_share_groups dsg ON dsg.id = ds.share_group_id
        WHERE ds.shared_by_device_id = ?
          AND COALESCE(ds.is_library_reel, 0) = 0
        ORDER BY ds.created_at DESC, ds.id ASC
        """,
        (sharer_device_id,),
    ).fetchall()
    conn.close()
    return [dict(r) for r in rows]


def get_all_device_shares() -> list[dict]:
    """Return every shared post item, newest first, with its author and group metadata."""
    conn = get_read_conn()
    rows = conn.execute(
        """
        SELECT ds.id AS share_id, ds.media_id, ds.source_type, ds.source_key,
               ds.relative_path, ds.size, ds.modified_time, ds.caption,
               ds.shared_by_device_id, ds.created_at, ds.share_group_id,
               ds.original_shared_by_device_id, ds.repost_of_share_id,
               d.device_name AS shared_by_name, d.username AS shared_by_username,
               d.device_model AS shared_by_model,
               COALESCE(dsg.caption, ds.caption) AS group_caption,
               dsg.post_kind AS post_kind, dsg.post_title AS post_title
        FROM device_shares ds
        LEFT JOIN devices d ON d.device_id = ds.shared_by_device_id
        LEFT JOIN device_share_groups dsg ON dsg.id = ds.share_group_id
        WHERE COALESCE(ds.is_library_reel, 0) = 0
        ORDER BY ds.created_at DESC, ds.id ASC
        """
    ).fetchall()
    conn.close()
    return [dict(r) for r in rows]


def get_all_share_targets_for_admin() -> list[dict]:
    """Return recipient device names for all shared-post groups."""
    conn = get_read_conn()
    rows = conn.execute(
        """
        SELECT DISTINCT ds.share_group_id, dst.target_device_id,
               d.device_name, d.device_model, d.username
        FROM device_shares ds
        JOIN device_share_targets dst ON dst.share_id = ds.id
        LEFT JOIN devices d ON d.device_id = dst.target_device_id
        WHERE ds.share_group_id IS NOT NULL
        """
    ).fetchall()
    conn.close()
    return [dict(row) for row in rows]


def get_all_share_targets_for_sharer(sharer_device_id: str) -> dict[str, list[dict]]:
    """Return all target devices for every group owned by sharer_device_id in one query.

    Returns a dict mapping share_group_id -> list of target device dicts.
    Replaces N individual get_share_targets_for_group calls in the desktop UI.
    """
    conn = get_read_conn()
    rows = conn.execute(
        """
        SELECT DISTINCT ds.share_group_id,
               dst.target_device_id,
               d.device_name, d.device_model, d.username
        FROM device_share_groups dsg
        JOIN device_shares ds ON ds.share_group_id = dsg.id
        JOIN device_share_targets dst ON dst.share_id = ds.id
        LEFT JOIN devices d ON d.device_id = dst.target_device_id
        WHERE dsg.shared_by_device_id = ?
        """,
        (sharer_device_id,),
    ).fetchall()
    conn.close()
    result: dict[str, list[dict]] = {}
    for r in rows:
        gid = r["share_group_id"]
        if gid not in result:
            result[gid] = []
        result[gid].append({
            "target_device_id": r["target_device_id"],
            "device_name":      r["device_name"],
            "device_model":     r["device_model"],
            "username":         r["username"],
        })
    return result


def get_unseen_share_notifications(target_device_id: str) -> list[dict]:
    """Return post groups shared TO this device that it has not yet been notified about."""
    conn = get_read_conn()
    rows = conn.execute(
        """
        SELECT dsg.id AS group_id, dsg.caption, dsg.post_kind, dsg.post_title,
               dsg.created_at, dsg.shared_by_device_id,
               d.device_name AS shared_by_name, d.username AS shared_by_username,
               COUNT(DISTINCT ds.id) AS item_count
        FROM device_share_targets t
        JOIN device_shares ds ON ds.id = t.share_id
        JOIN device_share_groups dsg ON dsg.id = ds.share_group_id
        LEFT JOIN devices d ON d.device_id = dsg.shared_by_device_id
        WHERE t.target_device_id = ? AND t.seen = 0
        GROUP BY dsg.id
        ORDER BY dsg.created_at DESC
        """,
        (target_device_id,),
    ).fetchall()
    conn.close()

    enriched: list[dict] = []
    for r in rows:
        d = dict(r)
        sharer_id = d.get("shared_by_device_id")
        if sharer_id == "desktop-server":
            server_name = get_device_display_name("desktop-server")
            d["shared_by"] = server_name
            d["shared_by_name"] = server_name
            d["shared_by_device_name"] = server_name
            d["device_name"] = server_name
        else:
            disp = format_device_display_name(
                username=d.get("shared_by_username"),
                device_name=d.get("shared_by_name"),
                device_id=sharer_id,
                fallback=sharer_id or "Nearby Device",
            )
            name_val = disp if disp and disp != "Unknown device" else (d.get("shared_by_name") or get_device_display_name(sharer_id, fallback=sharer_id or "Nearby Device"))
            d["shared_by"] = name_val
            d["shared_by_name"] = d.get("shared_by_name") or name_val
            d["shared_by_device_name"] = d.get("shared_by_device_name") or name_val
            d["device_name"] = d.get("device_name") or name_val
        enriched.append(d)
    return enriched


def mark_share_notifications_seen(target_device_id: str, group_ids: list[str]) -> None:
    """Mark the given post groups as seen/notified for this target device."""
    group_ids = [g for g in (group_ids or []) if g]
    if not group_ids:
        return
    conn = get_conn()
    placeholders = ",".join("?" for _ in group_ids)
    conn.execute(
        f"""
        UPDATE device_share_targets
        SET seen = 1
        WHERE target_device_id = ?
          AND share_id IN (
              SELECT ds.id FROM device_shares ds WHERE ds.share_group_id IN ({placeholders})
          )
        """,
        (target_device_id, *group_ids),
    )
    conn.commit()
    conn.close()


def get_share_targets_for_group(group_id: str, requesting_device_id: str = None) -> list[dict]:
    """Return all target devices that can see any share in a group. Owner-only if requesting_device_id is provided."""
    conn = get_read_conn()
    if requesting_device_id:
        row = conn.execute(
            "SELECT shared_by_device_id FROM device_share_groups WHERE id = ?",
            (group_id,),
        ).fetchone()
        if not row or row["shared_by_device_id"] != requesting_device_id:
            conn.close()
            return []
    rows = conn.execute(
        """
        SELECT DISTINCT dst.target_device_id, d.device_name, d.device_model, d.username
        FROM device_shares ds
        JOIN device_share_targets dst ON dst.share_id = ds.id
        LEFT JOIN devices d ON d.device_id = dst.target_device_id
        WHERE ds.share_group_id = ?
        """,
        (group_id,),
    ).fetchall()
    conn.close()
    return [dict(r) for r in rows]


def delete_device_share_group(group_id: str, requesting_device_id: str) -> bool:
    """Delete all shares belonging to a group. Only the original sharer may do this.

    Explicitly cleans up device_share_targets, device_shares, and device_share_groups.
    Returns True if rows were deleted, False if not authorized or not found.
    """
    conn = get_conn()
    row = conn.execute(
        "SELECT shared_by_device_id, post_kind FROM device_share_groups WHERE id = ?",
        (group_id,),
    ).fetchone()
    if not row or row["shared_by_device_id"] != requesting_device_id:
        conn.close()
        return False
    post_kind = row["post_kind"]
    share_ids = [
        r["id"]
        for r in conn.execute(
            "SELECT id FROM device_shares WHERE share_group_id = ?", (group_id,)
        ).fetchall()
    ]
    media_ids = [
        r["media_id"]
        for r in conn.execute(
            "SELECT media_id FROM device_shares WHERE share_group_id = ?", (group_id,)
        ).fetchall()
    ]
    if share_ids:
        placeholders = ",".join("?" * len(share_ids))
        conn.execute(f"DELETE FROM device_share_targets WHERE share_id IN ({placeholders})", share_ids)
        conn.execute(f"DELETE FROM saved_reels WHERE share_id IN ({placeholders})", share_ids)
        conn.execute(f"DELETE FROM reel_watch_history WHERE share_id IN ({placeholders})", share_ids)
    _cleanup_persisted_share_files(share_ids)
    conn.execute("DELETE FROM device_shares WHERE share_group_id = ?", (group_id,))
    conn.execute("DELETE FROM device_share_groups WHERE id = ?", (group_id,))
    conn.commit()
    conn.close()
    if post_kind == "quiz":
        _cleanup_quiz_group_metadata(group_id)
    _cleanup_orphaned_media(media_ids)
    return True


def delete_device_share(share_id: int, requesting_device_id: str) -> bool:
    """Delete a single share. If it is the last share in a group, delete the group too."""
    conn = get_conn()
    row = conn.execute(
        "SELECT shared_by_device_id, share_group_id, media_id FROM device_shares WHERE id = ?",
        (share_id,),
    ).fetchone()
    if not row or row["shared_by_device_id"] != requesting_device_id:
        conn.close()
        return False
    group_id = row["share_group_id"]
    media_id = row["media_id"]
    if group_id:
        remaining = conn.execute(
            "SELECT COUNT(*) AS cnt FROM device_shares WHERE share_group_id = ?",
            (group_id,),
        ).fetchone()["cnt"]
        if remaining <= 1:
            conn.close()
            return delete_device_share_group(group_id, requesting_device_id)
    conn.execute("DELETE FROM device_share_targets WHERE share_id = ?", (share_id,))
    conn.execute("DELETE FROM saved_reels WHERE share_id = ?", (share_id,))
    conn.execute("DELETE FROM reel_watch_history WHERE share_id = ?", (share_id,))
    _cleanup_persisted_share_files([share_id])
    conn.execute("DELETE FROM device_shares WHERE id = ?", (share_id,))
    conn.commit()
    conn.close()
    _cleanup_orphaned_media([media_id])
    return True


def remove_share_group_target(group_id: str, target_device_id: str, requesting_device_id: str) -> bool:
    """Remove one target device from all shares in a group.

    Allowed if requesting_device_id is the original sharer OR if target_device_id == requesting_device_id (recipient hiding from own feed).
    Returns True if target was removed.
    """
    conn = get_conn()
    row = conn.execute(
        "SELECT shared_by_device_id FROM device_share_groups WHERE id = ?",
        (group_id,),
    ).fetchone()
    if not row:
        conn.close()
        return False
    if row["shared_by_device_id"] != requesting_device_id and target_device_id != requesting_device_id:
        conn.close()
        return False
    # Get all share_ids in this group
    share_ids = [
        r["share_id"]
        for r in conn.execute(
            "SELECT id AS share_id FROM device_shares WHERE share_group_id = ?", (group_id,)
        ).fetchall()
    ]
    if not share_ids:
        conn.close()
        return False
    placeholders = ",".join("?" * len(share_ids))
    conn.execute(
        f"DELETE FROM device_share_targets WHERE share_id IN ({placeholders}) AND target_device_id = ?",
        (*share_ids, target_device_id),
    )
    conn.commit()
    conn.close()
    return True


def add_share_group_targets(group_id: str, target_device_ids: list[str], requesting_device_id: str) -> bool:
    conn = get_conn()
    row = conn.execute(
        "SELECT shared_by_device_id FROM device_share_groups WHERE id = ?",
        (group_id,),
    ).fetchone()
    if not row or row["shared_by_device_id"] != requesting_device_id:
        conn.close()
        return False
    share_ids = [
        r["id"]
        for r in conn.execute(
            "SELECT id FROM device_shares WHERE share_group_id = ?", (group_id,)
        ).fetchall()
    ]
    targets = [t for t in (target_device_ids or []) if t and t != requesting_device_id]
    if not share_ids or not targets:
        conn.close()
        return False
    conn.executemany(
        "INSERT OR IGNORE INTO device_share_targets (share_id, target_device_id) VALUES (?, ?)",
        [(sid, t) for sid in share_ids for t in targets],
    )
    conn.commit()
    conn.close()
    return True


def remove_share_target(share_id: int, target_device_id: str, requesting_device_id: str) -> bool:
    """Remove one target device from a share. Owner or self-removal allowed."""
    conn = get_conn()
    row = conn.execute(
        "SELECT shared_by_device_id, share_group_id FROM device_shares WHERE id = ?",
        (share_id,),
    ).fetchone()
    if not row:
        conn.close()
        return False
    if row["shared_by_device_id"] != requesting_device_id and target_device_id != requesting_device_id:
        conn.close()
        return False
    group_id = row["share_group_id"]
    if group_id:
        conn.close()
        return remove_share_group_target(group_id, target_device_id, requesting_device_id)
    conn.execute(
        "DELETE FROM device_share_targets WHERE share_id = ? AND target_device_id = ?",
        (share_id, target_device_id),
    )
    conn.commit()
    conn.close()
    return True


def get_device_share_by_id(share_id: int) -> dict | None:
    """Return a single device share row (for serving/authorization), or None."""
    conn = get_read_conn()
    row = conn.execute(
        """
        SELECT id AS share_id, media_id, source_type, source_key, relative_path,
               size, modified_time, caption, shared_by_device_id, created_at, share_group_id,
               is_library_reel
        FROM device_shares WHERE id = ?
        """,
        (share_id,),
    ).fetchone()
    conn.close()
    return dict(row) if row else None


def is_share_target(share_id: int, device_id: str) -> bool:
    """Return True if device_id is a delivery target of the given share."""
    conn = get_read_conn()
    row = conn.execute(
        "SELECT 1 FROM device_share_targets WHERE share_id = ? AND target_device_id = ? LIMIT 1",
        (share_id, device_id),
    ).fetchone()
    conn.close()
    return row is not None


def update_share_group_items(group_id: str, requesting_device_id: str, new_items: list[dict]) -> bool:
    conn = get_conn()
    row = conn.execute(
        "SELECT shared_by_device_id FROM device_share_groups WHERE id = ?",
        (group_id,),
    ).fetchone()
    if not row or row["shared_by_device_id"] != requesting_device_id:
        conn.close()
        return False

    target_rows = conn.execute(
        """
        SELECT DISTINCT dst.target_device_id
        FROM device_shares ds
        JOIN device_share_targets dst ON dst.share_id = ds.id
        WHERE ds.share_group_id = ?
        """,
        (group_id,),
    ).fetchall()
    targets = [r["target_device_id"] for r in target_rows]

    old_ids = [r["id"] for r in conn.execute(
        "SELECT id FROM device_shares WHERE share_group_id = ?", (group_id,)
    ).fetchall()]

    if old_ids:
        ph = ",".join("?" * len(old_ids))
        conn.execute(f"DELETE FROM device_share_targets WHERE share_id IN ({ph})", old_ids)
        _cleanup_persisted_share_files(old_ids)
        conn.execute("DELETE FROM device_shares WHERE share_group_id = ?", (group_id,))

    meta = conn.execute(
        "SELECT caption, created_at FROM device_share_groups WHERE id = ?", (group_id,)
    ).fetchone()
    cap    = meta["caption"] if meta else None
    now_ts = meta["created_at"] if meta else int(_time.time())

    for it in new_items:
        source_type   = it["source_type"]
        source_key    = it["source_key"]
        relative_path = it["relative_path"]
        size          = int(it.get("size") or 0)
        modified_time = int(it.get("modified_time") or 0)
        media_id      = get_or_create_media_id(source_type, source_key, relative_path, size, modified_time)
        cur           = conn.execute(
            """
            INSERT INTO device_shares
                (media_id, source_type, source_key, relative_path, size, modified_time,
                 caption, shared_by_device_id, created_at, share_group_id)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (media_id, source_type, source_key, relative_path, size, modified_time,
             cap, requesting_device_id, now_ts, group_id),
        )
        share_id = cur.lastrowid
        if targets:
            conn.executemany(
                "INSERT OR IGNORE INTO device_share_targets (share_id, target_device_id) VALUES (?, ?)",
                [(share_id, t) for t in targets],
            )

    conn.commit()
    conn.close()
    return True


# ─── Saved Reels & Reposts Helpers ─────────────────────────────────────────────

def save_reel(device_id: str, reel_id: str, share_id: int, media_id: int | None = None) -> bool:
    """Save/bookmark a reel for a device (server-side bookmark)."""
    conn = get_conn()
    now_ts = int(_time.time())
    conn.execute(
        """
        INSERT INTO saved_reels (device_id, reel_id, share_id, media_id, created_at)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(device_id, reel_id) DO UPDATE SET
            share_id = excluded.share_id,
            media_id = COALESCE(excluded.media_id, saved_reels.media_id),
            created_at = excluded.created_at
        """,
        (device_id, str(reel_id), int(share_id), media_id, now_ts),
    )
    conn.commit()
    conn.close()
    return True


def unsave_reel(device_id: str, reel_id: str) -> bool:
    """Remove a saved reel bookmark for a device."""
    conn = get_conn()
    cur = conn.execute(
        "DELETE FROM saved_reels WHERE device_id = ? AND reel_id = ?",
        (device_id, str(reel_id)),
    )
    deleted = cur.rowcount > 0
    conn.commit()
    conn.close()
    return deleted


def toggle_save_reel(device_id: str, reel_id: str, share_id: int, media_id: int | None = None) -> bool:
    """Toggle save status. Library reels are intentionally saveable by their owner."""
    conn = get_conn()
    row = conn.execute(
        "SELECT 1 FROM saved_reels WHERE device_id = ? AND (reel_id = ? OR share_id = ?) LIMIT 1",
        (device_id, str(reel_id), int(share_id)),
    ).fetchone()
    if row:
        conn.execute(
            "DELETE FROM saved_reels WHERE device_id = ? AND (reel_id = ? OR share_id = ?)",
            (device_id, str(reel_id), int(share_id)),
        )
        saved = False
    else:
        # Access control: ensure device has permission to view this share before saving, and is not saving its own reel
        access = conn.execute(
            """
            SELECT ds.shared_by_device_id, ds.original_shared_by_device_id, ds.is_library_reel
            FROM device_shares ds
            WHERE ds.id = ?
              AND (
                ds.is_library_reel = 1
                OR ds.shared_by_device_id = ?
                OR EXISTS (SELECT 1 FROM device_share_targets dst WHERE dst.share_id = ds.id AND dst.target_device_id = ?)
              )
            """,
            (int(share_id), device_id, device_id),
        ).fetchone()
        if not access:
            conn.close()
            raise PermissionError("Access denied: You do not have permission to save this reel.")

        if not access["is_library_reel"] and (access["shared_by_device_id"] == device_id or access["original_shared_by_device_id"] == device_id):
            conn.close()
            raise PermissionError("Cannot save your own reels.")

        now_ts = int(_time.time())
        conn.execute(
            """
            INSERT OR REPLACE INTO saved_reels (device_id, reel_id, share_id, media_id, created_at)
            VALUES (?, ?, ?, ?, ?)
            """,
            (device_id, str(reel_id), int(share_id), media_id, now_ts),
        )
        saved = True
    conn.commit()
    conn.close()
    return saved


def get_saved_reel_ids(device_id: str) -> set[str]:
    """Return set of reel_ids saved by this device."""
    conn = get_read_conn()
    rows = conn.execute(
        "SELECT reel_id FROM saved_reels WHERE device_id = ?",
        (device_id,),
    ).fetchall()
    conn.close()
    return {r["reel_id"] for r in rows}


def get_saved_reels(device_id: str, offset: int = 0, limit: int = 50) -> list[dict]:
    """Return saved regular and private-library reels, newest saved first."""
    conn = get_read_conn()
    rows = conn.execute(
        """
        SELECT sr.reel_id, sr.share_id, sr.created_at AS saved_at,
               ds.media_id, ds.source_type, ds.source_key, ds.relative_path,
               ds.size, ds.modified_time, ds.caption, ds.shared_by_device_id,
               ds.created_at, ds.share_group_id,
               ds.original_shared_by_device_id, ds.repost_of_share_id, ds.is_library_reel,
               d.device_name AS shared_by_name, d.username AS shared_by_username,
               orig_d.device_name AS orig_shared_by_name, orig_d.username AS orig_shared_by_username,
               COALESCE(dsg.caption, ds.caption) AS group_caption,
               dsg.post_kind AS post_kind, dsg.post_title AS post_title
        FROM saved_reels sr
        JOIN device_shares ds ON ds.id = sr.share_id
        LEFT JOIN devices d ON d.device_id = ds.shared_by_device_id
        LEFT JOIN devices orig_d ON orig_d.device_id = ds.original_shared_by_device_id
        LEFT JOIN device_share_groups dsg ON dsg.id = ds.share_group_id
        WHERE sr.device_id = ?
          AND (
            ds.is_library_reel = 1
            OR (
              ds.shared_by_device_id != ?
              AND (ds.original_shared_by_device_id IS NULL OR ds.original_shared_by_device_id != ?)
              AND EXISTS (SELECT 1 FROM device_share_targets dst WHERE dst.share_id = ds.id AND dst.target_device_id = ?)
            )
          )
        ORDER BY sr.created_at DESC
        LIMIT ? OFFSET ?
        """,
        (device_id, device_id, device_id, device_id, limit, offset),
    ).fetchall()
    conn.close()
    return [dict(r) for r in rows]


def record_watch_history(
    device_id: str,
    reel_id: str,
    share_id: int,
    media_id: int | None = None,
    watch_time_sec: float = 0.0,
    duration_sec: float = 0.0,
) -> bool:
    """Record or update a watched reel entry. Keeps only the latest view per reel."""
    if not device_id or not reel_id:
        return False
    conn = get_conn()
    now_ts = int(_time.time())
    conn.execute(
        """
        INSERT INTO reel_watch_history (device_id, reel_id, share_id, media_id, watched_at, watch_time_sec, duration_sec)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(device_id, reel_id) DO UPDATE SET
            share_id = excluded.share_id,
            media_id = COALESCE(excluded.media_id, reel_watch_history.media_id),
            watched_at = excluded.watched_at,
            watch_time_sec = excluded.watch_time_sec,
            duration_sec = excluded.duration_sec
        """,
        (device_id, str(reel_id), int(share_id), media_id, now_ts, float(watch_time_sec), float(duration_sec)),
    )
    conn.commit()
    conn.close()
    return True


def delete_watch_history_item(device_id: str, reel_id: str, share_id: int | None = None) -> bool:
    """Remove a reel from a device's watch history by reel_id or share_id."""
    if not device_id:
        return False
    conn = get_conn()
    if share_id is not None:
        cur = conn.execute(
            "DELETE FROM reel_watch_history WHERE device_id = ? AND (reel_id = ? OR share_id = ?)",
            (device_id, str(reel_id), int(share_id)),
        )
    else:
        cur = conn.execute(
            "DELETE FROM reel_watch_history WHERE device_id = ? AND reel_id = ?",
            (device_id, str(reel_id)),
        )
    deleted = cur.rowcount > 0
    conn.commit()
    conn.close()
    return deleted


def get_watch_history(device_id: str, offset: int = 0, limit: int = 50) -> list[dict]:
    """Return watched reels for a device, newest watched first."""
    conn = get_read_conn()
    rows = conn.execute(
        """
        SELECT rwh.reel_id, rwh.share_id, rwh.watched_at, rwh.watch_time_sec, rwh.duration_sec,
               ds.media_id, ds.source_type, ds.source_key, ds.relative_path,
               ds.size, ds.modified_time, ds.caption, ds.shared_by_device_id,
               ds.created_at, ds.share_group_id,
               ds.original_shared_by_device_id, ds.repost_of_share_id, ds.is_library_reel,
               d.device_name AS shared_by_name, d.username AS shared_by_username,
               orig_d.device_name AS orig_shared_by_name, orig_d.username AS orig_shared_by_username,
               COALESCE(dsg.caption, ds.caption) AS group_caption,
               dsg.post_kind AS post_kind, dsg.post_title AS post_title
        FROM reel_watch_history rwh
        JOIN device_shares ds ON ds.id = rwh.share_id
        LEFT JOIN devices d ON d.device_id = ds.shared_by_device_id
        LEFT JOIN devices orig_d ON orig_d.device_id = ds.original_shared_by_device_id
        LEFT JOIN device_share_groups dsg ON dsg.id = ds.share_group_id
        WHERE rwh.device_id = ?
        ORDER BY rwh.watched_at DESC
        LIMIT ? OFFSET ?
        """,
        (device_id, limit, offset),
    ).fetchall()
    conn.close()
    return [dict(r) for r in rows]


def repost_reel(shared_by_device_id: str, share_id: int, target_device_ids: list[str], caption: str | None = None) -> dict:
    """
    Repost an existing reel to specified target devices with post_kind='reel_repost'.
    Stores original creator reference so both reposter and original author info are preserved.
    Prevents reposting own reels and excludes the original author and self from targets to eliminate loops.
    """
    import uuid as _uuid
    conn = get_conn()
    orig = conn.execute(
        """
        SELECT ds.media_id, ds.source_type, ds.source_key, ds.relative_path,
               ds.size, ds.modified_time, ds.caption, ds.shared_by_device_id,
               ds.original_shared_by_device_id, ds.is_library_reel
        FROM device_shares ds
        WHERE ds.id = ?
        """,
        (int(share_id),),
    ).fetchone()

    if not orig:
        conn.close()
        return {"ok": False, "error": "Reel to repost was not found."}

    # If already a repost, preserve original author, otherwise sharer is original author
    orig_creator_id = orig["original_shared_by_device_id"] or orig["shared_by_device_id"]

    # Library reels are privately catalogued source files, not posts authored by
    # the viewer, so they remain repostable.  Normal own posts keep their
    # existing restriction.
    if not orig["is_library_reel"] and (orig_creator_id == shared_by_device_id or orig["shared_by_device_id"] == shared_by_device_id):
        conn.close()
        return {"ok": False, "error": "You cannot repost your own reel."}

    # Access control: reposter must be an authorized recipient of this share
    recipient = conn.execute(
        "SELECT 1 FROM device_share_targets WHERE share_id = ? AND target_device_id = ?",
        (int(share_id), shared_by_device_id),
    ).fetchone()
    if not recipient and not orig["is_library_reel"]:
        conn.close()
        return {"ok": False, "error": "You do not have permission to repost this reel."}

    # Filter out reposter, original creator, and direct sharer to eliminate looping
    targets = [
        t for t in (target_device_ids or [])
        if t and t != shared_by_device_id and t != orig_creator_id and t != orig["shared_by_device_id"]
    ]
    if not targets:
        conn.close()
        return {"ok": False, "error": "Cannot repost to the original author or yourself. Select other target devices."}

    group_id = str(_uuid.uuid4())
    now_ts = int(_time.time())
    cap = (caption or "").strip() or None

    conn.execute(
        """
        INSERT INTO device_share_groups
            (id, caption, shared_by_device_id, created_at, post_kind, post_title)
        VALUES (?, ?, ?, ?, 'reel_repost', 'Reposted Reel')
        """,
        (group_id, cap, shared_by_device_id, now_ts),
    )

    cur = conn.execute(
        """
        INSERT INTO device_shares
            (media_id, source_type, source_key, relative_path, size, modified_time,
             caption, shared_by_device_id, created_at, share_group_id,
             original_shared_by_device_id, repost_of_share_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            orig["media_id"],
            orig["source_type"],
            orig["source_key"],
            orig["relative_path"],
            orig["size"],
            orig["modified_time"],
            cap,
            shared_by_device_id,
            now_ts,
            group_id,
            orig_creator_id,
            int(share_id),
        ),
    )
    new_share_id = cur.lastrowid

    conn.executemany(
        "INSERT OR IGNORE INTO device_share_targets (share_id, target_device_id, seen) VALUES (?, ?, 0)",
        [(new_share_id, t) for t in targets],
    )

    conn.commit()
    conn.close()
    return {"ok": True, "share_id": new_share_id, "group_id": group_id}


def get_repost_counts_for_media_ids(media_ids: list[int]) -> dict[int, int]:
    """Return dict mapping media_id -> count of reposts."""
    if not media_ids:
        return {}
    conn = get_read_conn()
    placeholders = ",".join(["?"] * len(media_ids))
    rows = conn.execute(
        f"""
        SELECT ds.media_id, COUNT(DISTINCT ds.id) AS cnt
        FROM device_shares ds
        JOIN device_share_groups dsg ON dsg.id = ds.share_group_id
        WHERE ds.media_id IN ({placeholders})
          AND dsg.post_kind = 'reel_repost'
        GROUP BY ds.media_id
        """,
        media_ids,
    ).fetchall()
    conn.close()
    return {r["media_id"]: r["cnt"] for r in rows}


def get_user_reposted_info(device_id: str) -> tuple[set[int], set[int]]:
    """Return (set of media_ids, set of repost_of_share_ids) that this device has reposted."""
    if not device_id:
        return set(), set()
    conn = get_read_conn()
    rows = conn.execute(
        """
        SELECT ds.media_id, ds.repost_of_share_id
        FROM device_shares ds
        JOIN device_share_groups dsg ON dsg.id = ds.share_group_id
        WHERE ds.shared_by_device_id = ?
          AND dsg.post_kind = 'reel_repost'
        """,
        (device_id,),
    ).fetchall()
    conn.close()
    media_ids = {r["media_id"] for r in rows if r["media_id"] is not None}
    share_ids = {r["repost_of_share_id"] for r in rows if r["repost_of_share_id"] is not None}
    return media_ids, share_ids


def get_user_reposted_media_ids(device_id: str) -> set[int]:
    """Return set of media_ids that this device has reposted."""
    media_ids, _ = get_user_reposted_info(device_id)
    return media_ids


def cancel_repost(reposter_device_id: str, share_id: int) -> dict:
    """
    Remove a user's repost of a reel in one operation.
    Finds the repost share group created by this device for this share/media and deletes it.
    """
    conn = get_conn()
    # 1. Check if share_id is directly the repost share created by this user
    row = conn.execute(
        """
        SELECT ds.id, ds.share_group_id, ds.media_id, ds.repost_of_share_id
        FROM device_shares ds
        JOIN device_share_groups dsg ON dsg.id = ds.share_group_id
        WHERE ds.id = ? AND ds.shared_by_device_id = ? AND dsg.post_kind = 'reel_repost'
        """,
        (int(share_id), reposter_device_id),
    ).fetchone()

    # 2. Or if share_id is the original share, find the repost created by reposter_device_id
    if not row:
        row = conn.execute(
            """
            SELECT ds.id, ds.share_group_id, ds.media_id, ds.repost_of_share_id
            FROM device_shares ds
            JOIN device_share_groups dsg ON dsg.id = ds.share_group_id
            WHERE ds.shared_by_device_id = ?
              AND dsg.post_kind = 'reel_repost'
              AND (
                ds.repost_of_share_id = ?
                OR ds.repost_of_share_id = (SELECT repost_of_share_id FROM device_shares WHERE id = ?)
                OR (ds.media_id IS NOT NULL AND ds.media_id = (SELECT media_id FROM device_shares WHERE id = ?))
              )
            LIMIT 1
            """,
            (reposter_device_id, int(share_id), int(share_id), int(share_id)),
        ).fetchone()

    if not row:
        conn.close()
        return {"ok": False, "error": "No active repost found to cancel."}

    group_id = row["share_group_id"]
    conn.close()

    # Delete the entire share group and its targets/saves
    deleted = delete_device_share_group(group_id, reposter_device_id)
    return {"ok": deleted, "group_id": group_id}


def get_liked_reels(device_id: str, offset: int = 0, limit: int = 50) -> list[dict]:
    """Return list of reels liked/reacted to by device_id (excluding own device's reels), newest reaction first."""
    conn = get_read_conn()
    rows = conn.execute(
        """
        SELECT ds.id AS share_id, ds.id AS reel_id, MAX(r.created_at) AS liked_at, '❤️' AS liked_emoji,
               ds.media_id, ds.source_type, ds.source_key, ds.relative_path,
               ds.size, ds.modified_time, ds.caption, ds.shared_by_device_id,
               ds.created_at, ds.share_group_id,
               ds.original_shared_by_device_id, ds.repost_of_share_id, ds.is_library_reel,
               d.device_name AS shared_by_name, d.username AS shared_by_username,
               orig_d.device_name AS orig_shared_by_name, orig_d.username AS orig_shared_by_username,
               COALESCE(dsg.caption, ds.caption) AS group_caption,
               dsg.post_kind AS post_kind, dsg.post_title AS post_title
        FROM reactions r
        JOIN device_shares ds ON ds.media_id = r.media_id
        LEFT JOIN devices d ON d.device_id = ds.shared_by_device_id
        LEFT JOIN devices orig_d ON orig_d.device_id = ds.original_shared_by_device_id
        LEFT JOIN device_share_groups dsg ON dsg.id = ds.share_group_id
        WHERE r.source_id = ?
          AND r.scope = 'reel'
          AND (
            ds.is_library_reel = 1
            OR (
              ds.shared_by_device_id != ?
              AND (ds.original_shared_by_device_id IS NULL OR ds.original_shared_by_device_id != ?)
              AND EXISTS (SELECT 1 FROM device_share_targets dst WHERE dst.share_id = ds.id AND dst.target_device_id = ?)
            )
          )
        GROUP BY ds.media_id
        ORDER BY MAX(r.created_at) DESC
        LIMIT ? OFFSET ?
        """,
        (device_id, device_id, device_id, device_id, limit, offset),
    ).fetchall()
    conn.close()
    return [dict(r) for r in rows]


def get_reposted_reels(device_id: str, offset: int = 0, limit: int = 50) -> list[dict]:
    """Return list of reels reposted by device_id (excluding own original posts), newest first."""
    conn = get_read_conn()
    rows = conn.execute(
        """
        SELECT ds.id AS share_id, ds.id AS reel_id, ds.created_at AS reposted_at,
               ds.media_id, ds.source_type, ds.source_key, ds.relative_path,
               ds.size, ds.modified_time, ds.caption, ds.shared_by_device_id,
               ds.created_at, ds.share_group_id,
               ds.original_shared_by_device_id, ds.repost_of_share_id,
               d.device_name AS shared_by_name, d.username AS shared_by_username,
               orig_d.device_name AS orig_shared_by_name, orig_d.username AS orig_shared_by_username,
               COALESCE(dsg.caption, ds.caption) AS group_caption,
               dsg.post_kind AS post_kind, dsg.post_title AS post_title
        FROM device_shares ds
        JOIN device_share_groups dsg ON dsg.id = ds.share_group_id
        LEFT JOIN devices d ON d.device_id = ds.shared_by_device_id
        LEFT JOIN devices orig_d ON orig_d.device_id = ds.original_shared_by_device_id
        WHERE ds.shared_by_device_id = ?
          AND dsg.post_kind = 'reel_repost'
          AND (ds.original_shared_by_device_id IS NOT NULL AND ds.original_shared_by_device_id != ?)
        ORDER BY ds.created_at DESC
        LIMIT ? OFFSET ?
        """,
        (device_id, device_id, limit, offset),
    ).fetchall()
    conn.close()
    return [dict(r) for r in rows]


def record_reel_telemetry(device_id: str, events: list[dict]) -> int:
    """Record batch of reel playback telemetry events from a device."""
    if not device_id or not events:
        return 0
    conn = get_conn()
    now_ts = int(_time.time())
    inserted = 0
    try:
        for ev in events:
            if not isinstance(ev, dict):
                continue
            share_id = ev.get("share_id")
            if not share_id:
                continue
            try:
                share_id = int(share_id)
            except (ValueError, TypeError):
                continue
            media_id = ev.get("media_id")
            if media_id is not None:
                try:
                    media_id = int(media_id)
                except (ValueError, TypeError):
                    media_id = None
            try:
                watch_time = float(ev.get("watch_time") or ev.get("watch_time_sec") or 0.0)
            except (ValueError, TypeError):
                watch_time = 0.0
            try:
                duration = float(ev.get("duration") or ev.get("duration_sec") or 0.0)
            except (ValueError, TypeError):
                duration = 0.0
            try:
                completion_rate = float(ev.get("completion_rate") or 0.0)
            except (ValueError, TypeError):
                completion_rate = 0.0
            try:
                loops = int(ev.get("loops") or 0)
            except (ValueError, TypeError):
                loops = 0
            skipped = 1 if ev.get("skipped") else 0
            try:
                raw_ts = ev.get("timestamp")
                ts = int(raw_ts) if raw_ts is not None else now_ts
                if ts > 10000000000:  # Convert JS millisecond timestamp to seconds
                    ts = int(ts / 1000)
            except (ValueError, TypeError):
                ts = now_ts

            conn.execute(
                """
                INSERT INTO reel_telemetry
                    (device_id, share_id, media_id, watch_time_sec, duration_sec, completion_rate, loops, skipped, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (device_id, share_id, media_id, watch_time, duration, completion_rate, loops, skipped, ts),
            )
            inserted += 1
        conn.commit()
    finally:
        conn.close()
    return inserted


def get_reel_view_counts(share_ids: list[int]) -> dict[int, int]:
    """Return dict mapping share_id -> total view count (non-skipped plays)."""
    if not share_ids:
        return {}
    conn = get_read_conn()
    try:
        placeholders = ",".join(["?"] * len(share_ids))
        rows = conn.execute(
            f"""
            SELECT share_id, COUNT(*) AS view_count
            FROM reel_telemetry
            WHERE share_id IN ({placeholders}) AND skipped = 0
            GROUP BY share_id
            """,
            share_ids,
        ).fetchall()
        return {r["share_id"]: r["view_count"] for r in rows}
    finally:
        conn.close()


def get_reel_durations(share_ids: list[int]) -> dict[int, float]:
    """Return dict mapping share_id -> max duration_sec recorded in telemetry."""
    if not share_ids:
        return {}
    conn = get_read_conn()
    try:
        placeholders = ",".join(["?"] * len(share_ids))
        rows = conn.execute(
            f"""
            SELECT share_id, MAX(duration_sec) AS max_duration
            FROM reel_telemetry
            WHERE share_id IN ({placeholders}) AND duration_sec > 0
            GROUP BY share_id
            """,
            share_ids,
        ).fetchall()
        return {r["share_id"]: round(float(r["max_duration"]), 2) for r in rows if r["max_duration"]}
    finally:
        conn.close()


