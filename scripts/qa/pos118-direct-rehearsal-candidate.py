#!/usr/bin/env python3
"""Construct only the pinned POS-118 review candidate, never production SQL."""
import argparse
import hashlib
import os
from pathlib import Path
import re
import urllib.request

COMMIT = "6186524e9d8d72f4d73bd55a018ff9848efa5b90"
REPO = "sstdevelopaminno/CpIPOS"
FRAGMENTS = (
    ("docs/ops/pos118-ingredient-price-schema-candidate.sql", "fec45c6cc51f1fabd57394ad66fd452973ad37bc2f5caed68a139c3b7a82a770"),
    ("docs/ops/pos118-ingredient-choice-schema-candidate.sql", "ddf234dfe589e446f8bb4edcc481b0ff6ee0fd980fa0a4410b4f140b44c27d04"),
    ("docs/ops/pos118-menu-line-schema-candidate.sql", "b41f2f23fcbbe2d04005463a629ea28fd320b571d23f49db3e775158e6a73d6f"),
    ("docs/ops/pos118-cashier-quote-schema-candidate.sql", "bac61b904384cbcce55b2871aff0de3ddb7c0f3aff1a98cf1071154b578553af"),
    ("docs/ops/pos118-order-tx-schema-candidate.sql", "c711ab4b059df58a0176ffed5a0dc5c589a8e06d0b99bbe0791140bef2bbf92f"),
    ("docs/ops/pos118-full-cash-refund-schema-candidate.sql", "c2ad2094fd982844dd096bf28efc9e16c98f7fa267b91b59830d717e5437fc38"),
    ("docs/ops/pos118-shift-close-schema-candidate.sql", "dce77364ff4f299a9627db57d92667f8a8650d31fe7a28f0eb9a21183be956ac"),
    ("docs/ops/pos118-kitchen-schema-candidate.sql", "ca638b7a5c126f2b1555ce91469816d63546a6b06d2db1804d5d79e81a1502ec"),
    ("docs/ops/pos118-unpaid-recovery-schema-candidate.sql", "1b4c5d2ba5f5f004758d41e9571368ea1998831c671c1d7c8266b450a82bb150"),
    ("docs/ops/pos118-canonical-bypass-guard-schema-candidate.sql", "5b858c09ed8c43ca2be8045ddc6a93c024fbde6313aa57b7b19d6d5017953ddb"),
    ("docs/ops/pos118-direct-food-schema-candidate.sql", "38adc49b802c2e3802403f7a118a350ff98c104b6f89c2213d6b2cd15686e5e8"),
    ("docs/ops/pos118-direct-food-cancel-schema-candidate.sql", "51beea939958a3e6e8c62f6d2f7eff21cec517862875624c60af3c8972b24e8c"),
    ("docs/ops/pos118-manual-transfer-schema-candidate.sql", "1067cd43b627a13afbd1e2875f8e2732b425a6b7d7a7d91b918b9c59d3492e4f"),
)
MAX_FRAGMENT = 100_000
MAX_BUNDLE = 300_000
EXPECTED_BUNDLE = "05f2bf6becbec32a1103561552485a4902e8f2086b7d8d1ec9cb8a8cbbfe2637"

def verified_fragment(path, raw, expected):
    if len(raw)>MAX_FRAGMENT or hashlib.sha256(raw).hexdigest()!=expected:
        raise ValueError("candidate checksum or size")
    text=raw.decode("utf-8", errors="strict")
    if not text.endswith("\n") or "\r" in text:
        raise ValueError("fragment newline")
    lines=text[:-1].split("\n")
    starts=[i for i,l in enumerate(lines) if l.strip() and not l.lstrip().startswith("--")]
    boundaries=[i for i,l in enumerate(lines) if re.match(r"^\s*(begin;|commit;|rollback;|\\)",l,re.I)]
    if len(boundaries)==2 and starts and boundaries==[starts[0],len(lines)-1] and lines[starts[0]]=="begin;" and lines[-1]=="commit;":
        del lines[-1]
        del lines[starts[0]]
    elif boundaries:
        raise ValueError("unexpected transaction boundary")
    return ("-- source "+path+"\n"+"\n".join(lines)+"\n").encode("utf-8")

def assemble(read):
    parts=[verified_fragment(path,read(path),expected) for path,expected in FRAGMENTS]
    bundle=("-- Review-only atomic schema rehearsal; exact source "+COMMIT+"\nbegin;\n").encode()+b"\n".join(parts)+b"\ncommit;\n"
    if len(bundle)>MAX_BUNDLE or hashlib.sha256(bundle).hexdigest()!=EXPECTED_BUNDLE:
        raise ValueError("bundle size or checksum")
    return bundle

def remote(path):
    url="https://api.github.com/repos/"+REPO+"/contents/"+path+"?ref="+COMMIT
    req=urllib.request.Request(url,headers={"Authorization":"Bearer "+os.environ["GH_READ_TOKEN"],"Accept":"application/vnd.github.raw+json","User-Agent":"CpiPOS-readonly-schema-rehearsal"})
    with urllib.request.urlopen(req,timeout=30) as response:
        return response.read(MAX_FRAGMENT+1)

def selftest():
    raw=b"-- synthetic\nbegin;\nselect 1;\ncommit;\n"
    expected=hashlib.sha256(raw).hexdigest()
    assert verified_fragment('synthetic.sql',raw,expected)==b'-- source synthetic.sql\n-- synthetic\nselect 1;\n'
    for bad in (raw+b'rollback;\n', b'begin;\n\\i external.sql\ncommit;\n', b'begin;\nselect 1;\n'):
        try: verified_fragment('synthetic.sql',bad,hashlib.sha256(bad).hexdigest())
        except ValueError: pass
        else: raise AssertionError('unsafe fragment accepted')
    try: verified_fragment('synthetic.sql',raw,'0'*64)
    except ValueError: pass
    else: raise AssertionError('bad checksum accepted')
    print('POS118_DIRECT_COMPOSER_SYNTHETIC_PASS')

def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("output",type=Path,nargs='?')
    parser.add_argument('--selftest',action='store_true')
    parser.add_argument("--local-test-root",type=Path)
    args=parser.parse_args()
    if args.selftest:
        if args.output or args.local_test_root: parser.error('selftest is disconnected')
        selftest()
        return
    if args.output is None: parser.error('output required')
    read=remote if args.local_test_root is None else lambda p:(args.local_test_root/p).read_bytes()
    output=assemble(read)
    args.output.write_bytes(output)
    print("POS118_DIRECT_IMMUTABLE_13_FRAGMENTS_PASS")
    print("BUNDLE_SHA256="+hashlib.sha256(output).hexdigest())

if __name__=="__main__":
    main()
