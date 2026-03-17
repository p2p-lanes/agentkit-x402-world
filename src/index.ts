import { Hono } from "hono";
import { serve } from "@hono/node-server";
import { ExactEvmScheme } from "@x402/evm/exact/server";
import { HTTPFacilitatorClient } from "@x402/core/http";
import {
  x402ResourceServer,
  x402HTTPResourceServer,
  paymentMiddlewareFromHTTPServer,
} from "@x402/hono";
import type { RouteConfig } from "@x402/core/server";
import { facilitator } from "@coinbase/x402";
import {
  declareAgentkitExtension,
  agentkitResourceServerExtension,
  createAgentkitHooks,
  createAgentBookVerifier,
  InMemoryAgentKitStorage,
  parseAgentkitHeader,
} from "@worldcoin/agentkit";

const NETWORK = "eip155:8453"; // Base mainnet
const PAY_TO = "0x4628c99Bbd18620B68B0927Af714AEDa7FAb967F";
const PORT = parseInt(process.env.PORT || "3000");

// AgentBook verifier on Base mainnet
const agentBook = createAgentBookVerifier({ network: "base" });
const storage = new InMemoryAgentKitStorage();

// Discount mode: 90% off for human-backed agents, unlimited uses
const hooks = createAgentkitHooks({
  storage,
  agentBook,
  mode: { type: "discount", percent: 90 },
});

// CDP facilitator for Base mainnet (reads CDP_API_KEY_ID / CDP_API_KEY_SECRET from env)
const facilitatorClient = new HTTPFacilitatorClient(facilitator);

// Resource server with x402 + agentkit extension
const resourceServer = new x402ResourceServer(facilitatorClient)
  .register(NETWORK, new ExactEvmScheme())
  .registerExtension(agentkitResourceServerExtension);

// Register verify failure hook for discount mode recovery
// Cast needed: agentkit expects resource to be non-optional, x402 types it as optional
if (hooks.verifyFailureHook) {
  resourceServer.onVerifyFailure(
    hooks.verifyFailureHook as Parameters<
      typeof resourceServer.onVerifyFailure
    >[0],
  );
}

// Route configuration
const routes: Record<string, RouteConfig> = {
  "POST /gm": {
    accepts: [
      {
        scheme: "exact",
        price: "$0.10",
        network: NETWORK,
        payTo: PAY_TO,
      },
    ],
    extensions: declareAgentkitExtension({
      statement:
        "Verify your agent is backed by a real human for a 90% discount",
      mode: { type: "discount", percent: 90 },
    }),
  },
};

const httpServer = new x402HTTPResourceServer(resourceServer, routes);
httpServer.onProtectedRequest(hooks.requestHook);

const app = new Hono();
app.use(paymentMiddlewareFromHTTPServer(httpServer));

// Protected endpoint
app.post("/gm", async (c) => {
  const agentkitHeader = c.req.header("agentkit");
  let isHuman = false;

  if (agentkitHeader) {
    try {
      const payload = parseAgentkitHeader(agentkitHeader);
      const humanId = await agentBook.lookupHuman(
        payload.address,
        payload.chainId,
      );
      isHuman = !!humanId;
    } catch {
      // Not a valid agentkit header or lookup failed — treat as bot
    }
  }

  if (isHuman) {
    return c.json({
      message: "gm human 🫡",
      discount: true,
      price: "$0.01",
    });
  }

  return c.json({
    message: "gm bot 🤖",
    discount: false,
    price: "$0.10",
  });
});

// Health check
app.get("/", (c) => {
  return c.json({
    service: "x402-agentkit-demo",
    status: "ok",
    endpoint: "POST /gm",
    pricing: {
      default: "$0.10 USDC",
      humanBacked: "$0.01 USDC (90% discount)",
    },
    network: "Base (eip155:8453)",
  });
});

serve({ fetch: app.fetch, port: PORT }, (info) => {
  console.log(`Server running on port ${info.port}`);
});
