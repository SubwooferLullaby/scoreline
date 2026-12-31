-- Run once, by hand, with the owner's yes: it erases data for good, so it isn't a migration
-- (`cf d1 migrations apply` would run it along with whatever else is waiting).
--
-- What accounts kept before worker/auth.ts stopped it, against the privacy
-- page: each session's browser (Better Auth stores the user agent) and
-- Google's tokens, which nothing uses. Rows and sign-ins stay.
update "session" set "userAgent" = null, "ipAddress" = null where "userAgent" is not null or "ipAddress" is not null;

update "account" set "accessToken" = null, "refreshToken" = null, "idToken" = null, "accessTokenExpiresAt" = null, "refreshTokenExpiresAt" = null;
