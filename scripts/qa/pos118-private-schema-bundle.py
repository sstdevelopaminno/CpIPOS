#!/usr/bin/env python3
"""Private, bounded POS-118 schema-only handoff. Never print bundle/TOC content."""
import argparse
import base64
import datetime as dt
import hashlib
import json
import os
import pathlib
import re
import subprocess
import sys
import tempfile

REF = "deejlitaivfnsbwqdugy"
REPO = "sstdevelopaminno/CpIPOS"
ENV = "pos-schema-readonly"
PREFIX = "CPI_POS118_SCHEMA_EXPORT_"
CHUNK = 40000
COUNT = 32
MAX = CHUNK * COUNT
ROLES = re.compile(r"[A-Za-z_][A-Za-z0-9_]{0,62}")
HASH = re.compile(r"[a-f0-9]{64}")
UTC = dt.timezone.utc

def require(condition):
    if not condition:
        raise ValueError("EXPORT_REJECTED")

def validate_toc(toc):
    # pg_restore --list contains a header and one entry per TOC item. Reject
    # data-bearing and external-connection entries before any schema restore.
    # PostgreSQL 17 uses SERVER (not FOREIGN SERVER) for pg_foreign_server.
    require(isinstance(toc, str))
    entries = 0
    for line in toc.splitlines():
        if not line.strip() or line.startswith(";"):
            continue
        m = re.fullmatch(r"\d+;\s+\d+\s+\d+\s+(.+)", line)
        require(m is not None)
        item = m.group(1)
        require(not re.match(r"(TABLE DATA|SEQUENCE SET|MATERIALIZED VIEW DATA|BLOB(S| DATA| COMMENTS)?|LARGE OBJECT|STATISTICS DATA|SUBSCRIPTION|PUBLICATION|SERVER|FOREIGN SERVER|USER MAPPING)(\s|$)", item))
        entries += 1
    require(entries > 0)

def make_bundle(dump, roles, version, now):
    require(isinstance(dump, bytes) and dump.startswith(b"PGDMP"))
    require(type(version) is int and 170000 <= version <= 179999)
    require(isinstance(roles, list) and all(isinstance(r, str) and ROLES.fullmatch(r) and not r.startswith("pg_") and r != "postgres" for r in roles))
    require(len(roles) == len(set(roles)) and len(roles) <= 500)
    obj = {"format":"cpi-pos118-private-schema-v1","project":REF,
           "captured_utc":now.isoformat(timespec="seconds"),
           "server_version_num":version,"schema_sha256":hashlib.sha256(dump).hexdigest(),
           "role_names":sorted(roles),"archive_b64":base64.b64encode(dump).decode("ascii")}
    raw = json.dumps(obj,separators=(",",":"),ensure_ascii=True).encode("ascii")
    require(0 < len(raw) <= MAX)
    return raw

def unpack(raw, expected, now):
    require(isinstance(raw, bytes) and 0 < len(raw) <= MAX)
    require(HASH.fullmatch(expected) is not None and hashlib.sha256(raw).hexdigest() == expected)
    obj = json.loads(raw)
    require(isinstance(obj, dict) and set(obj) == {"format","project","captured_utc","server_version_num","schema_sha256","role_names","archive_b64"})
    require(obj["format"] == "cpi-pos118-private-schema-v1" and obj["project"] == REF)
    captured = dt.datetime.fromisoformat(obj["captured_utc"])
    require(captured.tzinfo is not None and dt.timedelta(seconds=-60) <= now-captured <= dt.timedelta(hours=2))
    archive = base64.b64decode(obj["archive_b64"],validate=True)
    require(HASH.fullmatch(obj["schema_sha256"]) is not None and hashlib.sha256(archive).hexdigest() == obj["schema_sha256"])
    require(make_bundle(archive,obj["role_names"],obj["server_version_num"],captured) == raw)
    return archive,obj["role_names"]

def shards(raw):
    require(0 < len(raw) <= MAX)
    return [raw[i:i+CHUNK].decode("ascii") for i in range(0,len(raw),CHUNK)]

def read_shards():
    entries=[]
    ended=False
    for i in range(1,COUNT+1):
        value=os.environ.get(f"{PREFIX}{i:02d}","")
        if not value:
            ended=True
            continue
        require(not ended and len(value) <= CHUNK and value.isascii())
        entries.append(value)
    require(entries and all(len(v)==CHUNK for v in entries[:-1]))
    return "".join(entries).encode("ascii")

def main():
    os.umask(0o077)
    p=argparse.ArgumentParser()
    s=p.add_subparsers(dest="mode",required=True)
    q=s.add_parser("pack"); q.add_argument("dump"); q.add_argument("roles"); q.add_argument("toc"); q.add_argument("version",type=int); q.add_argument("output")
    q=s.add_parser("unpack"); q.add_argument("work"); q.add_argument("sha")
    q=s.add_parser("toc"); q.add_argument("file")
    q=s.add_parser("upload"); q.add_argument("bundle")
    q=s.add_parser("selftest")
    a=p.parse_args()
    now=dt.datetime.now(UTC)
    if a.mode=="pack":
        validate_toc(pathlib.Path(a.toc).read_text())
        raw=make_bundle(pathlib.Path(a.dump).read_bytes(),json.loads(pathlib.Path(a.roles).read_text()),a.version,now)
        with pathlib.Path(a.output).open("xb") as f: f.write(raw)
        print("PRIVATE_EXPORT_BUNDLE_SHA256="+hashlib.sha256(raw).hexdigest())
    elif a.mode=="unpack":
        raw=read_shards()
        archive,roles=unpack(raw,a.sha,now)
        work=pathlib.Path(a.work)
        with (work/"schema.dump").open("xb") as f: f.write(archive)
        with (work/"role-names.json").open("x") as f: json.dump(roles,f)
        print("PRIVATE_EXPORT_BUNDLE_HASH_AND_FRESHNESS_PASS")
    elif a.mode=="toc":
        validate_toc(pathlib.Path(a.file).read_text())
        print("PRIVATE_EXPORT_SCHEMA_ONLY_TOC_PASS")
    elif a.mode=="upload":
        # Local administrator only: environment secrets, never repository files/artifacts.
        raw=pathlib.Path(a.bundle).read_bytes()
        expected=hashlib.sha256(raw).hexdigest()
        unpack(raw,expected,now)
        names=[f"{PREFIX}{i:02d}" for i in range(1,COUNT+1)]
        cmd=["gh","secret","list","--repo",REPO,"--env",ENV,"--json","name"]
        listed=json.loads(subprocess.check_output(cmd,stderr=subprocess.DEVNULL))
        require(isinstance(listed,list) and not any(item["name"].startswith(PREFIX) for item in listed))
        chunks=shards(raw)
        require(len(listed)+len(chunks)<=100)
        for name,chunk in zip(names,chunks):
            subprocess.run(["gh","secret","set",name,"--repo",REPO,"--env",ENV],input=chunk.encode("ascii"),stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,check=True)
        print("PRIVATE_EXPORT_UPLOAD_PASS")
        print("PRIVATE_EXPORT_BUNDLE_SHA256="+expected)
    elif a.mode=="selftest":
        valid=make_bundle(b"PGDMP"+b"x"*70000,["authenticated","service_role"],170006,now)
        sha=hashlib.sha256(valid).hexdigest()
        assert unpack(valid,sha,now)[0].startswith(b"PGDMP")
        assert b"".join(x.encode("ascii") for x in shards(valid))==valid
        validate_toc("; PostgreSQL archive\n6; 1259 100 TABLE public fixture postgres")
        for bad in ["TABLE DATA public fixture postgres","SEQUENCE SET public fixture postgres","MATERIALIZED VIEW DATA public fixture postgres","BLOB 123 postgres","SUBSCRIPTION - s postgres","SERVER - s postgres","FOREIGN SERVER - s postgres","USER MAPPING - m postgres","PUBLICATION - p postgres"]:
            try: validate_toc("7; 0 0 "+bad)
            except ValueError: pass
            else: raise AssertionError("unsafe TOC")
        for raw,expected,ts in [(valid,"0"*64,now),(valid+b"x",sha,now),(valid,sha,now+dt.timedelta(hours=3))]:
            try: unpack(raw,expected,ts)
            except ValueError: pass
            else: raise AssertionError("invalid bundle")
        print("PRIVATE_EXPORT_SYNTHETIC_VALIDATION_PASS")

if __name__=="__main__":
    try: main()
    except (Exception, KeyboardInterrupt):
        # No exception input, secret contents, role name, path or subprocess stderr.
        raise SystemExit("PRIVATE_EXPORT_VALIDATION_FAILED") from None
