// Convex verifies the Clerk session JWT (JWT template named "convex") that the
// back-office pages send as `Authorization: Bearer ...`.
//
// CLERK_JWT_ISSUER_DOMAIN is the Clerk Frontend API URL of the instance:
//   dev:  https://topical-anchovy-4588.clerk.accounts.dev  (app "Mix and Greet")
//   prod: https://clerk.<custom domain>                    (after Clerk production is set up)
// Set it on the Convex deployment before pushing; a push with it unset fails.
export default {
  providers: [
    {
      domain: process.env.CLERK_JWT_ISSUER_DOMAIN,
      applicationID: "convex",
    },
  ],
};
