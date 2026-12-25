import jwt, { type FastifyJwtSignOptions } from '@fastify/jwt';
import { env } from '../lib/env.js';

export interface JwtPayload {
  /** lowercase 0x... wallet address */
  sub: string;
  /** chain id associated with the account session */
  chainId: number;
  /** Authentication proof used to establish this session. */
  authMethod?: 'siwe' | 'embedded-identity';
  /** Unique session identifier used for server-side logout revocation. */
  jti?: string;
  /** unix seconds — set by @fastify/jwt */
  iat?: number;
  exp?: number;
}

declare module '@fastify/jwt' {
  interface FastifyJWT {
    payload: JwtPayload;
    user: JwtPayload;
  }
}

export const jwtPluginOptions: {
  secret: string;
  sign: FastifyJwtSignOptions['sign'];
} = {
  secret: env.JWT_SECRET,
  sign: { expiresIn: '24h' },
};

export { jwt as jwtPlugin };
