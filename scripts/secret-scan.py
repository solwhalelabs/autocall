#!/usr/bin/env python3
"""Refuse to publish secrets. Usage: secret-scan.py FILE...   Exit 0 = clean, 2 = something looks secret (names the file and rule only).

Rules (F-10): PEM blocks, GitHub tokens, key/seed words, keyed RPC URLs, a Solana keypair written as a JSON byte array
(32+ numbers 0-255), a 64-byte secret as 128 hex chars, and any bare base58 string of 85-90 characters (the size of a
Solana secret key). Transaction signatures have that same size, so in JSON they are allowed only under the keys that
hold signatures (sig, signature, createTx, resolveTx, tx, txid, txSig), and in explorer transaction links."""
import json, re, sys

SIG_KEYS = {"sig", "signature", "createTx", "resolveTx", "tx", "txid", "txSig"}
WORDS = re.compile(r"PRIVATE KEY|ghp_[A-Za-z0-9]{20}|github_pat_|secretKey|secret_key|seed phrase|mnemonic|api[-_]?key=[A-Za-z0-9-]{8,}", re.I)
BYTES = re.compile(r"\[\s*(?:\d{1,3}\s*,\s*){31,}\d{1,3}\s*\]")
HEX128 = re.compile(r"(?<![0-9A-Fa-f])[0-9A-Fa-f]{128}(?![0-9A-Fa-f])")
EXPLORER_TX = re.compile(r"^https://(solscan\.io|explorer\.solana\.com)/tx/[1-9A-HJ-NP-Za-km-z]{80,90}(\?[A-Za-z0-9=&_-]*)?$")
B58 = re.compile(r"(?<![1-9A-HJ-NP-Za-km-z])[1-9A-HJ-NP-Za-km-z]{85,90}(?![1-9A-HJ-NP-Za-km-z])")

def json_strings(o, key=None):
    if isinstance(o, dict):
        for k, v in o.items():
            yield from json_strings(v, k)
    elif isinstance(o, list):
        for v in o:
            yield from json_strings(v, key)
    elif isinstance(o, str):
        yield key, o

def scan(path):
    rules = set()
    text = open(path, encoding="utf-8", errors="replace").read()
    if WORDS.search(text): rules.add("secret-word")
    if BYTES.search(text): rules.add("keypair-byte-array")
    if HEX128.search(text): rules.add("hex-secret")
    if path.endswith((".json", ".jsonl")):
        for line in (text.splitlines() if path.endswith(".jsonl") else [text]):
            if not line.strip(): continue
            try:
                doc = json.loads(line)
            except ValueError:
                if B58.search(line): rules.add("base58-secret")
                continue
            for key, s in json_strings(doc):
                if key not in SIG_KEYS and not EXPLORER_TX.match(s) and B58.search(s): rules.add("base58-secret")
    elif B58.search(text):
        rules.add("base58-secret")
    return sorted(rules)

if __name__ == "__main__":
    bad = False
    for f in sys.argv[1:]:
        r = scan(f)
        if r:
            bad = True
            print(f"SECRET SCAN: {f}: {', '.join(r)}")
    sys.exit(2 if bad else 0)
