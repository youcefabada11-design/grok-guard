// Run from this repository with: node --env-file=.env examples/invoice.ts
import { z } from "zod";
import { createBudget, createGrok } from "../src/index.ts";

const budget = createBudget({ limitUsd: 0.05 });
const grok = createGrok({ apiKey: process.env.XAI_API_KEY, budget });

const { data } = await grok.json({
  schema: z.object({ vendor: z.string(), total: z.number(), currency: z.string().length(3) }),
  prompt: "Invoice from Northwind Paper. 3 boxes at 12.50 euros each. Shipping 4 euros.",
});

console.log(data, `$${budget.spentUsd.toFixed(4)} spent, $${budget.remainingUsd.toFixed(4)} left`);
