-- Synthetic historical Aether v1 fixture, not a Selene database or migration input.
CREATE TABLE identities (slot TEXT PRIMARY KEY NOT NULL, id TEXT UNIQUE NOT NULL CHECK(length(id)=36)) STRICT;
CREATE TABLE managed_files (id TEXT PRIMARY KEY NOT NULL, sha256 TEXT NOT NULL CHECK(length(sha256)=64), size INTEGER NOT NULL CHECK(size>=0 AND size<=1024)) STRICT;
CREATE TABLE records (id TEXT PRIMARY KEY NOT NULL, owner_id TEXT NOT NULL REFERENCES identities(id), assistant_id TEXT NOT NULL REFERENCES identities(id), revision INTEGER NOT NULL CHECK(revision>=1), data TEXT NOT NULL, file_id TEXT REFERENCES managed_files(id), UNIQUE(owner_id,assistant_id,id)) STRICT;
CREATE INDEX records_scope_idx ON records(owner_id,assistant_id,id);
PRAGMA user_version = 1;
