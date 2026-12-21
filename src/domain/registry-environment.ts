/** The two EU DPP Registries: the test one, called acceptance, and the real one. */
export const REGISTRY_ENVIRONMENTS = ["acceptance", "production"] as const;

/** One of the two Registries. */
export type RegistryEnvironment = (typeof REGISTRY_ENVIRONMENTS)[number];

/** Where one Registry answers. */
export interface RegistryEndpoints {
  /** Submissions are sent here. */
  apiUrl: string;
  /** Results are read here. */
  dashboardUrl: string;
  /** Names the sign-in service; part of every signed sign-in. */
  issuer: string;
  tokenUrl: string;
  /** The Registry website, where the service account is created. */
  websiteUrl: string;
}

/**
 * The addresses the Commission publishes. They are fixed in the code: a setting that could
 * redirect the tool would let someone else receive your sign-ins.
 */
export const REGISTRY_ENDPOINTS: Record<RegistryEnvironment, RegistryEndpoints> = {
  acceptance: {
    apiUrl: "https://reg.acc.product-passport.ec.europa.eu",
    dashboardUrl: "https://reg.acc.product-passport.ec.europa.eu/dashboard",
    issuer: "https://auth.acc.product-passport.ec.europa.eu",
    tokenUrl: "https://auth.acc.product-passport.ec.europa.eu/oauth2/token",
    websiteUrl: "https://registry.acc.product-passport.ec.europa.eu",
  },
  production: {
    apiUrl: "https://reg.product-passport.ec.europa.eu",
    dashboardUrl: "https://reg.product-passport.ec.europa.eu/dashboard",
    issuer: "https://auth.product-passport.ec.europa.eu",
    tokenUrl: "https://auth.product-passport.ec.europa.eu/oauth2/token",
    websiteUrl: "https://registry.product-passport.ec.europa.eu",
  },
};

/** How each Registry is named to people. */
export const REGISTRY_NAME: Record<RegistryEnvironment, string> = {
  acceptance: "the test Registry",
  production: "the production Registry",
};
