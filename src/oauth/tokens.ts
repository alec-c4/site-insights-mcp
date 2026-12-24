import { hkdfSync } from "node:crypto";
import { EncryptJWT, SignJWT, jwtDecrypt, jwtVerify, type JWTPayload } from "jose";

/**
 * Stateless token service. Every artifact the authorization server hands out is
 * either a signed JWT (access tokens, DCR client IDs) or an encrypted JWT
 * (authorization codes, refresh tokens, pending authorization requests), so the
 * server needs no database. Keys are derived from AUTH_SECRET with HKDF; rotating
 * the secret invalidates everything at once.
 */

export type SealedPurpose = "authz_request" | "google_state" | "code" | "refresh";

export interface AccessTokenClaims {
  sub: string;
  client_id: string;
  scope: string;
}

export class TokenService {
  private readonly signKey: Uint8Array;
  private readonly encKey: Uint8Array;

  constructor(
    secret: string,
    private readonly issuer: string,
  ) {
    const ikm = Buffer.from(secret, "utf8");
    this.signKey = new Uint8Array(hkdfSync("sha256", ikm, "site-insights-mcp", "jws-hs256", 32));
    this.encKey = new Uint8Array(hkdfSync("sha256", ikm, "site-insights-mcp", "jwe-a256gcm", 32));
  }

  async signAccessToken(claims: AccessTokenClaims, audience: string, ttlSeconds: number): Promise<string> {
    return new SignJWT({ client_id: claims.client_id, scope: claims.scope })
      .setProtectedHeader({ alg: "HS256", typ: "at+jwt" })
      .setIssuer(this.issuer)
      .setAudience(audience)
      .setSubject(claims.sub)
      .setIssuedAt()
      .setExpirationTime(`${ttlSeconds}s`)
      .setJti(crypto.randomUUID())
      .sign(this.signKey);
  }

  async verifyAccessToken(token: string, audience: string): Promise<AccessTokenClaims & { exp: number }> {
    const { payload, protectedHeader } = await jwtVerify(token, this.signKey, {
      issuer: this.issuer,
      audience,
      algorithms: ["HS256"],
      typ: "at+jwt",
    });
    if (protectedHeader.typ !== "at+jwt") throw new Error("wrong token type");
    if (typeof payload.sub !== "string" || typeof payload.client_id !== "string" || typeof payload.exp !== "number") {
      throw new Error("malformed access token");
    }
    return {
      sub: payload.sub,
      client_id: payload.client_id,
      scope: typeof payload.scope === "string" ? payload.scope : "",
      exp: payload.exp,
    };
  }

  /** Signs an arbitrary payload, used for DCR client IDs (must stay readable, not secret). */
  async sign(payload: JWTPayload, purpose: string): Promise<string> {
    return new SignJWT({ ...payload, pur: purpose })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuer(this.issuer)
      .setIssuedAt()
      .sign(this.signKey);
  }

  async verifySigned<T extends JWTPayload>(token: string, purpose: string): Promise<T> {
    const { payload } = await jwtVerify(token, this.signKey, { issuer: this.issuer, algorithms: ["HS256"] });
    if (payload.pur !== purpose) throw new Error("wrong token purpose");
    return payload as T;
  }

  async seal(payload: JWTPayload, purpose: SealedPurpose, ttlSeconds: number): Promise<string> {
    return new EncryptJWT({ ...payload, pur: purpose })
      .setProtectedHeader({ alg: "dir", enc: "A256GCM" })
      .setIssuer(this.issuer)
      .setIssuedAt()
      .setExpirationTime(`${ttlSeconds}s`)
      .setJti(crypto.randomUUID())
      .encrypt(this.encKey);
  }

  async unseal<T extends JWTPayload>(token: string, purpose: SealedPurpose): Promise<T> {
    const { payload } = await jwtDecrypt(token, this.encKey, {
      issuer: this.issuer,
      keyManagementAlgorithms: ["dir"],
      contentEncryptionAlgorithms: ["A256GCM"],
    });
    if (payload.pur !== purpose) throw new Error("wrong token purpose");
    return payload as T;
  }
}
