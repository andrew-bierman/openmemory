import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  CodeBlock,
  OpenMemoryLogo,
  Separator,
} from "@openmemory/ui";
import {
  ArrowRight,
  Brain,
  FlaskConical,
  GitFork,
  Github,
  MoonStar,
  Plug,
  Puzzle,
} from "lucide-react";
import type { ComponentType } from "react";
import { cleanBaseUrl } from "../../lib/urls";
import { useWorkspace } from "../workspace/workspace-context";
import { LandingBrain } from "./landing-brain";

const REPO_URL = "https://github.com/andrew-bierman/openmemory";

const FEATURES: ReadonlyArray<{
  description: string;
  icon: ComponentType<{ "aria-hidden"?: boolean; className?: string }>;
  title: string;
}> = [
  {
    description:
      "One OAuth URL for Claude, Cursor, Codex, ChatGPT, VS Code, and any MCP client.",
    icon: Plug,
    title: "MCP everywhere",
  },
  {
    description:
      "Explore memories as a living 3D graph of entities, links, and history.",
    icon: Brain,
    title: "Brain Atlas",
  },
  {
    description:
      "Background consolidation merges duplicates and links ideas, with one-click undo.",
    icon: MoonStar,
    title: "Dreaming",
  },
  {
    description:
      "Switch recall strategies — hybrid search, graph hops, decay — from research presets.",
    icon: FlaskConical,
    title: "Memory Lab",
  },
  {
    description:
      "A typed SDK and plugin hooks bring the same memory into your own agents.",
    icon: Puzzle,
    title: "Plugins SDK",
  },
  {
    description:
      "AGPL and Cloudflare-native. Deploy the same stack to your own account.",
    icon: GitFork,
    title: "Open source & self-host",
  },
];

const FAQ: ReadonlyArray<{ answer: string; question: string }> = [
  {
    answer:
      "Yes. The hosted free tier includes 250 memories and MCP access. Self-hosting is free and has no limits beyond your Cloudflare plan.",
    question: "Is OpenMemory free?",
  },
  {
    answer:
      "Any client that speaks MCP over HTTP: Claude, Claude Code, Cursor, Codex, ChatGPT, VS Code, Windsurf, and your own agents through the SDK.",
    question: "Which AI tools does it work with?",
  },
  {
    answer:
      "Each account gets an isolated SQLite-backed Durable Object. You can export everything as JSON at any time, or delete your account and its data.",
    question: "Where is my data stored?",
  },
  {
    answer:
      "Recall runs on BM25, vector search, and graph traversal — no LLM tokens on the hot path. Optional AI features are opt-in.",
    question: "Does recall call an LLM?",
  },
  {
    answer:
      "Yes. Clone the repository and deploy with Wrangler to your own Cloudflare account; the dashboard and MCP server ship together.",
    question: "Can I self-host it?",
  },
];

function GitHubSignIn({
  className,
  href,
  label = "Continue with GitHub",
}: Readonly<{ className?: string; href: string; label?: string }>) {
  return (
    <Button asChild className={className} size="default">
      <a href={href}>
        <Github aria-hidden="true" />
        {label}
      </a>
    </Button>
  );
}

function LandingNav({ loginHref }: Readonly<{ loginHref: string }>) {
  return (
    <header className="sticky top-0 z-30 border-b border-border bg-background/90 backdrop-blur">
      <nav
        aria-label="Site"
        className="mx-auto flex h-14 max-w-6xl items-center gap-2 px-4 sm:px-6"
      >
        <a className="flex h-10 min-w-0 items-center gap-2" href="/">
          <span className="brand-mark grid size-8 shrink-0 place-items-center overflow-hidden rounded-lg">
            <OpenMemoryLogo size={32} />
          </span>
          <span className="truncate font-semibold tracking-tight">
            OpenMemory
          </span>
        </a>
        <div className="ml-6 hidden items-center gap-1 md:flex">
          {[
            ["Features", "#features"],
            ["How it works", "#connect"],
            ["FAQ", "#faq"],
          ].map(([label, href]) => (
            <Button asChild key={href} size="sm" variant="ghost">
              <a href={href}>{label}</a>
            </Button>
          ))}
        </div>
        <div className="ml-auto flex items-center gap-1.5">
          <Button
            asChild
            className="size-10 sm:size-9"
            size="icon"
            variant="ghost"
          >
            <a
              aria-label="OpenMemory on GitHub"
              href={REPO_URL}
              rel="noopener noreferrer"
              target="_blank"
            >
              <Github aria-hidden="true" />
            </a>
          </Button>
          <Button asChild className="h-10 sm:h-9" variant="outline">
            <a href={loginHref}>Sign in</a>
          </Button>
        </div>
      </nav>
    </header>
  );
}

function Hero({ loginHref }: Readonly<{ loginHref: string }>) {
  return (
    <section className="mx-auto grid max-w-6xl items-center gap-10 px-4 pt-12 pb-16 sm:px-6 md:pt-20 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)]">
      <div className="flex min-w-0 flex-col items-start gap-5">
        <Badge className="gap-1.5" variant="outline">
          <span className="size-1.5 rounded-full bg-emerald-500" />
          Open source · MCP-native
        </Badge>
        <h1 className="text-4xl font-semibold tracking-tight text-balance sm:text-5xl">
          One memory for every AI agent you use.
        </h1>
        <p className="max-w-lg text-lg text-pretty text-muted-foreground">
          Claude, Cursor, and ChatGPT share a graph of what you know, decide,
          and prefer.
        </p>
        <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row">
          <GitHubSignIn className="h-11 px-5" href={loginHref} />
          <Button asChild className="h-11 px-5" variant="outline">
            <a href={REPO_URL} rel="noopener noreferrer" target="_blank">
              Self-host
              <ArrowRight aria-hidden="true" />
            </a>
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">
          Free tier · 250 memories · email sign-in also available
        </p>
      </div>
      <Card className="relative aspect-[4/3] min-w-0 overflow-hidden border-zinc-800 bg-zinc-950 p-0 shadow-xl">
        <LandingBrain />
        <div className="pointer-events-none absolute bottom-3 left-3 flex items-center gap-2">
          <Badge
            className="border-zinc-700 bg-zinc-900/80 text-zinc-100"
            variant="outline"
          >
            Brain Atlas · live demo
          </Badge>
        </div>
      </Card>
    </section>
  );
}

function Features() {
  return (
    <section
      aria-labelledby="features-title"
      className="border-t border-border bg-sidebar"
      id="features"
    >
      <div className="mx-auto max-w-6xl px-4 py-16 sm:px-6">
        <div className="mb-10 max-w-2xl">
          <h2
            className="text-2xl font-semibold tracking-tight sm:text-3xl"
            id="features-title"
          >
            Memory infrastructure, not another chat log
          </h2>
          <p className="mt-2 text-muted-foreground">
            Built for agents that work across tools and teams.
          </p>
        </div>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {FEATURES.map(({ description, icon: Icon, title }) => (
            <Card className="gap-0" key={title}>
              <CardHeader>
                <span className="mb-2 grid size-9 place-items-center rounded-lg border border-border bg-background">
                  <Icon aria-hidden className="size-4" />
                </span>
                <CardTitle>{title}</CardTitle>
                <CardDescription>{description}</CardDescription>
              </CardHeader>
            </Card>
          ))}
        </div>
      </div>
    </section>
  );
}

function ConnectSteps({
  loginHref,
  mcpUrl,
}: Readonly<{ loginHref: string; mcpUrl: string }>) {
  const steps = [
    {
      body: "GitHub or a one-time email code.",
      title: "Sign in",
    },
    {
      body: "Paste the MCP URL into your client.",
      title: "Add the server",
    },
    {
      body: "Your agent recalls and remembers across sessions.",
      title: "Start remembering",
    },
  ];
  return (
    <section
      aria-labelledby="connect-title"
      className="border-t border-border"
      id="connect"
    >
      <div className="mx-auto grid max-w-6xl gap-10 px-4 py-16 sm:px-6 lg:grid-cols-2">
        <div className="min-w-0">
          <h2
            className="text-2xl font-semibold tracking-tight sm:text-3xl"
            id="connect-title"
          >
            Connect your agent in three steps
          </h2>
          <ol className="mt-8 grid gap-6">
            {steps.map((step, index) => (
              <li className="flex gap-4" key={step.title}>
                <span className="grid size-8 shrink-0 place-items-center rounded-full bg-primary text-sm font-semibold text-primary-foreground tabular-nums">
                  {index + 1}
                </span>
                <div className="min-w-0">
                  <h3 className="font-medium">{step.title}</h3>
                  <p className="text-sm text-muted-foreground">{step.body}</p>
                </div>
              </li>
            ))}
          </ol>
          <GitHubSignIn
            className="mt-8 h-11 px-5"
            href={loginHref}
            label="Get started with GitHub"
          />
        </div>
        <Card className="min-w-0 self-start">
          <CardHeader>
            <CardTitle>Claude Code</CardTitle>
            <CardDescription>Other clients use the same URL.</CardDescription>
          </CardHeader>
          <CardContent>
            <CodeBlock
              code={`claude mcp add --transport http openmemory ${mcpUrl}`}
              language="bash"
            />
          </CardContent>
        </Card>
      </div>
    </section>
  );
}

function Faq() {
  return (
    <section
      aria-labelledby="faq-title"
      className="border-t border-border bg-sidebar"
      id="faq"
    >
      <div className="mx-auto max-w-3xl px-4 py-16 sm:px-6">
        <h2
          className="text-2xl font-semibold tracking-tight sm:text-3xl"
          id="faq-title"
        >
          Questions
        </h2>
        <Accordion className="mt-6" collapsible type="single">
          {FAQ.map((item) => (
            <AccordionItem key={item.question} value={item.question}>
              <AccordionTrigger>{item.question}</AccordionTrigger>
              <AccordionContent className="text-muted-foreground">
                {item.answer}
              </AccordionContent>
            </AccordionItem>
          ))}
        </Accordion>
      </div>
    </section>
  );
}

function Footer() {
  const links = [
    ["GitHub", REPO_URL],
    ["Privacy", `${REPO_URL}/blob/main/PRIVACY.md`],
    ["Security", `${REPO_URL}/blob/main/SECURITY.md`],
    ["License", `${REPO_URL}/blob/main/LICENSE`],
  ] as const;
  return (
    <footer className="border-t border-border">
      <div className="mx-auto flex max-w-6xl flex-col gap-4 px-4 py-8 text-sm text-muted-foreground sm:flex-row sm:items-center sm:justify-between sm:px-6">
        <div className="flex items-center gap-2">
          <OpenMemoryLogo size={20} />
          <span>OpenMemory · AGPL-3.0</span>
        </div>
        <nav aria-label="Footer" className="flex flex-wrap gap-x-1">
          {links.map(([label, href]) => (
            <Button
              asChild
              className="h-10 px-2 text-muted-foreground"
              key={label}
              size="sm"
              variant="ghost"
            >
              <a href={href} rel="noopener noreferrer" target="_blank">
                {label}
              </a>
            </Button>
          ))}
        </nav>
      </div>
    </footer>
  );
}

/** Marketing page for signed-out visitors at `/`. */
export function LandingPage() {
  const { apiUrl, loginHref } = useWorkspace();
  const baseUrl = cleanBaseUrl(apiUrl);
  const mcpUrl = `${baseUrl || "https://your-openmemory-host"}/mcp`;
  return (
    <div
      className="min-h-svh bg-background text-foreground"
      data-testid="landing-page"
    >
      <LandingNav loginHref={loginHref} />
      <main>
        <Hero loginHref={loginHref} />
        <Features />
        <ConnectSteps loginHref={loginHref} mcpUrl={mcpUrl} />
        <Faq />
        <section className="border-t border-border">
          <div className="mx-auto flex max-w-6xl flex-col items-start gap-4 px-4 py-14 sm:flex-row sm:items-center sm:justify-between sm:px-6">
            <h2 className="text-xl font-semibold tracking-tight">
              Give your agents a memory they keep.
            </h2>
            <GitHubSignIn className="h-11 px-5" href={loginHref} />
          </div>
        </section>
        <Separator />
      </main>
      <Footer />
    </div>
  );
}
