"use strict";

/**
 * Authentication module.
 *
 * Contains the classes used for connecting to databases.
 * @module auth
 */

import NoAuthProvider = require("./no-auth-provider");
import { AuthProvider, Authenticator } from "./provider";
import { PlainTextAuthProvider } from "./plain-text-auth-provider";
// Left for compatibility reasons.
// They are not in the declarations: see their export statement below.
// TODO: Remove after lib/datastax/deprecated-auth is converted to Typescript.
/**
 * @internal
 * @ignore
 */
// @ts-ignore
import DseGssapiAuthProvider = require("../datastax/deprecated-auth/dse-gssapi-auth-provider");
// TODO: Remove after lib/datastax/deprecated-auth is converted to Typescript.
/**
 * @internal
 * @ignore
 */
// @ts-ignore
import DsePlainTextAuthProvider = require("../datastax/deprecated-auth/dse-plain-text-auth-provider");

export { AuthenticatorCallback } from "./provider";

export { Authenticator, AuthProvider, NoAuthProvider, PlainTextAuthProvider };

/**
 * These deprecated classes stay in JavaScript for compatibility, and they throw when used.
 * They are not in the declarations, so that TypeScript users get an error at compile time.
 * @internal
 */
export { DseGssapiAuthProvider, DsePlainTextAuthProvider };
