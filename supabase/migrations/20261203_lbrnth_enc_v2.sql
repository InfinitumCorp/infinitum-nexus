-- LABYRINTH at-rest envelope v2 ("lbrnth-enc-v2"): 512-bit org keys, AES-256-GCM then
-- ChaCha20-Poly1305 cascade. v2 rows store a 24-byte nonce (two 12-byte nonces) and a 32-byte
-- tag (two 16-byte tags). Legacy v1 rows (12/16) remain valid until they are rewritten.
alter table lbrnth.org_snapshots drop constraint if exists org_snapshots_nonce_check;
alter table lbrnth.org_snapshots drop constraint if exists org_snapshots_tag_check;
alter table lbrnth.org_snapshots drop constraint if exists org_snapshots_envelope_check;
alter table lbrnth.org_snapshots add constraint org_snapshots_envelope_check
  check ((octet_length(nonce) = 12 and octet_length(tag) = 16) or (octet_length(nonce) = 24 and octet_length(tag) = 32));
