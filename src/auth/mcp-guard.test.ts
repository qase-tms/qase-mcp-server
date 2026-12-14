// src/auth/mcp-guard.test.ts
import { describe, it, expect, jest } from '@jest/globals';
import { errors } from 'jose';
import express, { type Request } from 'express';
import request from 'supertest';
import type { AuthInfo } from '@modelcontextprotocol/server';
import { createMcpGuard } from './mcp-guard.js';
import type { JwksVerifier } from './jwks-verifier.js';
import type { OAuthConfig } from './oauth-config.js';

const config = { resourceUrl: 'https://mcp.qase.io', publicUrl: 'https://mcp.qase.io' } as OAuthConfig;
const EXPECTED_RESOURCE = 'https://mcp.qase.io/.well-known/oauth-protected-resource';

function buildApp(verifier: JwksVerifier) {
  const app = express();
  app.use(express.json());
  app.post('/mcp', createMcpGuard(verifier, config), (_req, res) => {
    res.status(200).json({ ok: true });
  });
  return app;
}

const acceptAll: JwksVerifier = { verifyJwt: async () => ({ token: 't', clientId: 'c', scopes: [] }) };
const rejectAll: JwksVerifier = {
  verifyJwt: async () => {
    throw new Error('invalid');
  },
};

describe('createMcpGuard', () => {
  it('returns 401 with WWW-Authenticate when no token is present', async () => {
    const res = await request(buildApp(acceptAll)).post('/mcp').send({});
    expect(res.status).toBe(401);
    expect(res.headers['www-authenticate']).toContain(`resource_metadata="${EXPECTED_RESOURCE}"`);
  });

  it('returns 401 when a JWT fails validation', async () => {
    const res = await request(buildApp(rejectAll))
      .post('/mcp')
      .set('Authorization', 'Bearer aaa.bbb.ccc')
      .send({});
    expect(res.status).toBe(401);
    expect(res.headers['www-authenticate']).toContain(`resource_metadata="${EXPECTED_RESOURCE}"`);
  });

  it('logs why a JWT was rejected, without the token', async () => {
    const claimFailure: JwksVerifier = {
      verifyJwt: async () => {
        throw new errors.JWTClaimValidationFailed(
          '"nbf" claim timestamp check failed',
          {},
          'nbf',
          'check_failed',
        );
      },
    };
    const log = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await request(buildApp(claimFailure))
        .post('/mcp')
        .set('Authorization', 'Bearer aaa.bbb.ccc')
        .send({});
      const lines = log.mock.calls.map((c) => c.join(' ')).join('\n');
      expect(lines).toMatch(/ERR_JWT_CLAIM_VALIDATION_FAILED/);
      expect(lines).toMatch(/nbf/);
      expect(lines).not.toContain('aaa.bbb.ccc');
    } finally {
      log.mockRestore();
    }
  });

  it('passes a valid JWT through to the handler', async () => {
    const res = await request(buildApp(acceptAll))
      .post('/mcp')
      .set('Authorization', 'Bearer aaa.bbb.ccc')
      .send({});
    expect(res.status).toBe(200);
  });

  it('passes an opaque token through without JWKS validation', async () => {
    const res = await request(buildApp(rejectAll)) // rejectAll proves JWKS is skipped
      .post('/mcp')
      .set('Authorization', 'Bearer opaque-token-123')
      .send({});
    expect(res.status).toBe(200);
  });

  it('strips a trailing slash on resourceUrl when building the metadata URL', async () => {
    const cfgWithSlash = { resourceUrl: 'https://mcp.qase.io/', publicUrl: 'https://mcp.qase.io/' } as OAuthConfig;
    const app = express();
    app.use(express.json());
    app.post('/mcp', createMcpGuard(acceptAll, cfgWithSlash), (_req, res) => {
      res.status(200).json({ ok: true });
    });
    const res = await request(app).post('/mcp').send({});
    expect(res.status).toBe(401);
    expect(res.headers['www-authenticate']).toContain(`resource_metadata="${EXPECTED_RESOURCE}"`);
  });

  it('puts the verified token info on the request', async () => {
    const verifier: JwksVerifier = {
      verifyJwt: async () => ({
        token: 't',
        clientId: 'c',
        scopes: [],
        resource: new URL('https://mcp.qase.io/'),
        extra: { sub: 'user-42' },
      }),
    };
    const app = express();
    app.use(express.json());
    app.post('/mcp', createMcpGuard(verifier, config), (req, res) => {
      const auth = (req as Request & { auth?: AuthInfo }).auth;
      res.status(200).json({ sub: auth?.extra?.sub });
    });

    const res = await request(app).post('/mcp').set('Authorization', 'Bearer aaa.bbb.ccc').send({});

    expect(res.status).toBe(200);
    expect(res.body.sub).toBe('user-42');
  });

  it('emits a path-aware metadata URL when resourceUrl carries a path (RFC 9728)', async () => {
    const cfg = {
      resourceUrl: 'https://mcp.qase.io/mcp',
      publicUrl: 'https://mcp.qase.io',
    } as OAuthConfig;
    const app = express();
    app.use(express.json());
    app.post('/mcp', createMcpGuard(acceptAll, cfg), (_req, res) => res.status(200).json({ ok: true }));
    const res = await request(app).post('/mcp').send({});
    expect(res.status).toBe(401);
    expect(res.headers['www-authenticate']).toContain(
      'resource_metadata="https://mcp.qase.io/.well-known/oauth-protected-resource/mcp"',
    );
  });

  it('uses publicUrl origin (not resourceUrl) for the WWW-Authenticate metadata URL', async () => {
    const cfg = {
      resourceUrl: 'https://mcp.qase.io',
      publicUrl: 'http://localhost:3000',
    } as OAuthConfig;
    const app = express();
    app.use(express.json());
    app.post('/mcp', createMcpGuard(acceptAll, cfg), (_req, res) => res.status(200).json({ ok: true }));
    const res = await request(app).post('/mcp').send({});
    expect(res.status).toBe(401);
    expect(res.headers['www-authenticate']).toContain(
      'resource_metadata="http://localhost:3000/.well-known/oauth-protected-resource"',
    );
  });
});
