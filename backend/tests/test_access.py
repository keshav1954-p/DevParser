import time
from types import SimpleNamespace
from uuid import uuid4

import jwt
import pytest
from app import access
from cryptography.hazmat.primitives.asymmetric import ec
from fastapi import HTTPException
from fastapi.security import HTTPAuthorizationCredentials


@pytest.mark.parametrize(
    "case", ["valid", "expired", "issuer", "audience", "signature", "role", "missing"]
)
def test_token(case, monkeypatch):
    key = ec.generate_private_key(ec.SECP256R1())
    monkeypatch.setattr(
        access,
        "keys",
        SimpleNamespace(
            get_signing_key_from_jwt=lambda token: SimpleNamespace(key=key.public_key())
        ),
    )
    claims = {
        "sub": str(uuid4()),
        "role": "authenticated",
        "iat": int(time.time()) - 100,
        "exp": int(time.time()) + 60,
        "iss": access.ISSUER,
        "aud": access.AUDIENCE,
    }
    if case == "expired":
        claims["exp"] = 1
    if case == "role":
        claims["role"] = "anon"
    if case in ("issuer", "audience"):
        claims[case[:3]] = "wrong"
    token = jwt.encode(
        claims,
        key if case != "signature" else ec.generate_private_key(ec.SECP256R1()),
        algorithm="ES256",
        headers={"kid": "test"},
    )
    credentials = HTTPAuthorizationCredentials(scheme="Bearer", credentials=token)
    if case == "valid":
        assert str(access.authenticate(credentials).id) == claims["sub"]
    else:
        with pytest.raises(HTTPException) as error:
            access.authenticate(None if case == "missing" else credentials)
        assert error.value.status_code == (403 if case == "role" else 401)
