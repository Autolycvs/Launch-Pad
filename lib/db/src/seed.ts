import { db, venturesTable, agentsTable, memoryEntriesTable, timelineEventsTable, blueprintsTable } from "./index.js";

async function seed() {
  const existing = await db.select({ id: venturesTable.id }).from(venturesTable).limit(1);
  if (existing.length > 0) {
    console.log("Database already seeded — skipping.");
    process.exit(0);
  }

  console.log("Seeding database…");

  const [nexusai, founderos, quantumgtm] = await db
    .insert(venturesTable)
    .values([
      {
        name: "NexusAI",
        description: "AI-native CRM for enterprise sales teams. Automates pipeline management, forecasting, and rep coaching using LLMs.",
        stage: "validation",
        status: "active",
        industry: "Enterprise SaaS",
        targetMarket: "Mid-market B2B sales teams (50–500 reps)",
      },
      {
        name: "FounderOS",
        description: "Strategic operating system for early-stage founders. Combines AI agents, memory layers, and decision playbooks in one workspace.",
        stage: "mvp",
        status: "active",
        industry: "Productivity",
        targetMarket: "Pre-seed to Series A founders",
      },
      {
        name: "QuantumGTM",
        description: "LLM-powered go-to-market intelligence platform. Identifies ideal customer profiles, monitors buying signals, and orchestrates outreach.",
        stage: "ideation",
        status: "active",
        industry: "MarTech",
        targetMarket: "B2B SaaS GTM teams",
      },
    ])
    .returning();

  if (!nexusai || !founderos || !quantumgtm) throw new Error("Failed to insert ventures");

  await db.insert(agentsTable).values([
    {
      ventureId: nexusai.id,
      name: "Strategy Alpha",
      type: "strategy",
      status: "idle",
      description: "Core strategic advisor for NexusAI",
    },
    {
      ventureId: nexusai.id,
      name: "Market Probe",
      type: "market_testing",
      status: "idle",
      description: "Rapid market validation experiments",
    },
    {
      ventureId: founderos.id,
      name: "Ops Engine",
      type: "ops",
      status: "idle",
      description: "Operational playbooks for FounderOS",
    },
  ]);

  await db.insert(memoryEntriesTable).values([
    {
      ventureId: nexusai.id,
      title: "Competitive landscape Q2 2026",
      content:
        "Key competitors: Salesforce Einstein, Microsoft Copilot, Glean. Differentiator: deep workflow integration. Price: $50-200/seat/mo.",
      tags: ["competitors", "pricing"],
      source: "manual",
    },
    {
      ventureId: nexusai.id,
      title: "Target ICP definition",
      content:
        "Ideal customer: VP Sales at Series B+ SaaS company, 50-200 AEs, uses Salesforce, frustrated with manual forecasting. Pain: 4+ hours/week on CRM hygiene per rep.",
      tags: ["icp", "sales"],
      source: "agent",
    },
    {
      ventureId: founderos.id,
      title: "Product north star",
      content:
        "North star metric: weekly active founders running at least one agent workflow per week. Target: 500 WAF by end of Q3 2026.",
      tags: ["product", "vision"],
      source: "manual",
    },
  ]);

  await db.insert(timelineEventsTable).values([
    {
      ventureId: nexusai.id,
      eventType: "milestone",
      title: "First enterprise pilot signed",
      description: "Signed 90-day pilot with Acme Corp (Series C, 120 AEs). $0 ARR but strong validation signal.",
      occurredAt: new Date("2026-03-15"),
    },
    {
      ventureId: nexusai.id,
      eventType: "decision",
      title: "Pivot to vertical-specific models",
      description: "Decided to fine-tune separate models per vertical (SaaS, fintech, healthtech) instead of a general model. Longer roadmap but stronger differentiation.",
      occurredAt: new Date("2026-04-02"),
    },
    {
      ventureId: founderos.id,
      eventType: "milestone",
      title: "MVP shipped to beta users",
      description: "15 beta founders onboarded. NPS: 72. Top request: better agent memory and cross-venture context.",
      occurredAt: new Date("2026-04-20"),
    },
    {
      ventureId: quantumgtm.id,
      eventType: "note",
      title: "Initial research complete",
      description: "Interviewed 12 GTM leaders. Common theme: ICP drift is the #1 cause of missed quota. Opportunity confirmed.",
      occurredAt: new Date("2026-05-01"),
    },
  ]);

  await db.insert(blueprintsTable).values([
    {
      title: "B2B SaaS GTM Playbook",
      description:
        "A complete go-to-market framework for B2B SaaS startups targeting mid-market buyers. Includes ICP definition, channel strategy, and sales motion design.",
      category: "gtm",
      author: "VentureForge Team",
      tags: ["b2b", "saas", "outbound", "enterprise"],
      usageCount: 0,
      rating: 4.8,
    },
    {
      title: "Lean Validation Sprint",
      description:
        "14-day structured experiment to validate product-market fit assumptions with real customers. Zero code required for first 7 days.",
      category: "market_testing",
      author: "@pmf_hunter",
      tags: ["validation", "pmf", "lean", "mvp"],
      usageCount: 0,
      rating: 4.6,
    },
    {
      title: "Micro-Venture Launch Kit",
      description:
        "Launch a revenue-generating micro-SaaS in 30 days with this step-by-step operational blueprint. Includes pricing, acquisition, and monetization strategy.",
      category: "micro_venture",
      author: "@indie_stack",
      tags: ["micro-saas", "launch", "bootstrapped"],
      usageCount: 0,
      rating: 4.3,
    },
    {
      title: "Founder Narrative Framework",
      description:
        "Craft a compelling founder story and company narrative that resonates with investors, customers, and press. Includes templates and AI-guided prompts.",
      category: "narrative",
      author: "StoryOS",
      tags: ["storytelling", "fundraising", "branding"],
      usageCount: 0,
      rating: 4.5,
    },
  ]);

  console.log("Seed complete. Inserted: 3 ventures, 3 agents, 3 memory entries, 4 timeline events, 4 blueprints.");
}

seed()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("Seed failed:", err);
    process.exit(1);
  });
