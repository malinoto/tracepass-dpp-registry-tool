/** The key pair the Registry knows you by. The private part exists only in your folder. */
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  createSign,
  generateKeyPairSync,
  randomUUID,
  type KeyObject,
} from "node:crypto";

/** The curve of new keys: one of the two the Registry accepts. */
const CURVE = "secp384r1";

/** How each accepted curve signs: P-384 and P-521, as the Registry's integration guide lists. */
const SIGNING: Record<string, { alg: string; hash: string } | undefined> = {
  secp384r1: { alg: "ES384", hash: "sha384" },
  secp521r1: { alg: "ES512", hash: "sha512" },
};

/** A signed sign-in is valid this long; the Registry allows 60 to 120 seconds. */
const SIGN_IN_SECONDS = 90;

/** A new key pair, ready to be saved. */
export interface NewKeyPair {
  /** PEM, encrypted with the passphrase. */
  privateKey: string;
  /** PEM, for the Registry website. */
  publicKey: string;
  keyId: string;
}

/**
 * The Key ID the Registry proposes for a public key: the SHA-256 of the key's standard
 * binary form, in base64url. Working it out saves copying it from the website.
 * @param publicKey the public key
 * @returns the Key ID
 */
export function keyIdOf(publicKey: KeyObject): string {
  const spki = publicKey.export({ type: "spki", format: "der" });
  return createHash("sha256").update(spki).digest("base64url");
}

/**
 * Create a key pair.
 * @param passphrase encrypts the private key
 * @returns the pair
 */
export function createKeyPair(passphrase: string): NewKeyPair {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: CURVE });
  return {
    privateKey: privateKey
      .export({ type: "pkcs8", format: "pem", cipher: "aes-256-cbc", passphrase })
      .toString(),
    publicKey: publicKey.export({ type: "spki", format: "pem" }).toString(),
    keyId: keyIdOf(publicKey),
  };
}

const base64url = (value: unknown): string =>
  Buffer.from(JSON.stringify(value)).toString("base64url");

/** Signs the tool's sign-ins to the Registry. */
export class RegistryKey {
  private readonly signing: { alg: string; hash: string };

  private constructor(private readonly privateKey: KeyObject) {
    const signing = SIGNING[privateKey.asymmetricKeyDetails?.namedCurve ?? ""];
    if (!signing) throw new Error("The Registry accepts only P-384 and P-521 keys.");
    this.signing = signing;
  }

  /**
   * Open a private key.
   * @param pem the encrypted key
   * @param passphrase its passphrase
   * @returns the key, or null when the passphrase does not open it
   */
  public static open(pem: string, passphrase: string): RegistryKey | null {
    let privateKey: KeyObject;
    try {
      privateKey = createPrivateKey({ key: pem, passphrase });
    } catch {
      return null;
    }
    return new RegistryKey(privateKey);
  }

  /**
   * The Key ID of this key.
   * @returns the Key ID
   */
  public get keyId(): string {
    return keyIdOf(createPublicKey(this.privateKey));
  }

  /**
   * Sign one sign-in.
   * @param clientId the service account's Client ID
   * @param issuer the Registry's sign-in service
   * @param now the current time
   * @returns the signed statement, valid for 90 seconds and used once
   */
  public signIn(clientId: string, issuer: string, now: Date): string {
    const iat = Math.floor(now.getTime() / 1000);
    const header = { alg: this.signing.alg, kid: this.keyId, typ: "client-authentication+jwt" };
    const claims = {
      iss: clientId,
      sub: clientId,
      aud: issuer,
      iat,
      exp: iat + SIGN_IN_SECONDS,
      jti: randomUUID(),
    };
    const input = `${base64url(header)}.${base64url(claims)}`;
    const signature = createSign(this.signing.hash)
      .update(input)
      .sign({ key: this.privateKey, dsaEncoding: "ieee-p1363" });
    return `${input}.${signature.toString("base64url")}`;
  }
}
