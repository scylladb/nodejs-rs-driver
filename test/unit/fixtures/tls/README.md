# TLS fixtures

The files are for tests only. The private key is public: never use it anywhere else.

- `cert.pem` and `key.pem`: a self-signed certificate and its key.
- `client.p12`: the same pair as PKCS#12. The passphrase is `secret`.

Commands that created them:

```sh
openssl req -x509 -newkey rsa:2048 -nodes -keyout key.pem -out cert.pem -days 36500 -subj /CN=test
openssl pkcs12 -export -in cert.pem -inkey key.pem -out client.p12 -passout pass:secret
```
