"""
gen_cert.py — Generates a self-signed SSL certificate for local HTTPS development.
Run once: python gen_cert.py
"""
from OpenSSL import crypto

# Create key pair
k = crypto.PKey()
k.generate_key(crypto.TYPE_RSA, 2048)

# Create self-signed cert
cert = crypto.X509()
cert.get_subject().C = "KZ"
cert.get_subject().O = "AI Avatar Dev"
cert.get_subject().CN = "localhost"
cert.set_serial_number(1)
cert.gmtime_adj_notBefore(0)
cert.gmtime_adj_notAfter(365 * 24 * 60 * 60)  # 1 year
cert.set_issuer(cert.get_subject())
cert.set_pubkey(k)
cert.sign(k, "sha256")

with open("cert.pem", "wb") as f:
    f.write(crypto.dump_certificate(crypto.FILETYPE_PEM, cert))

with open("key.pem", "wb") as f:
    f.write(crypto.dump_privatekey(crypto.FILETYPE_PEM, k))

print("✅ cert.pem and key.pem generated successfully!")
