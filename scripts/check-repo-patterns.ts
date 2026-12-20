import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import ts from "typescript";

export interface PatternFinding {
  column: number;
  line: number;
  message: string;
  path: string;
  rule: string;
}

const SOURCE_EXTENSIONS = new Set([".ts", ".tsx", ".mts", ".cts"]);
const IGNORED_FILES = new Set(["apps/web/src/routeTree.gen.ts"]);
const GLOBAL_EVAL_RECEIVERS = new Set(["window", "globalThis", "self"]);

function toPosix(filePath: string): string {
  return filePath.split(path.sep).join("/");
}

function positionOf(sourceFile: ts.SourceFile, node: ts.Node) {
  const { line, character } = sourceFile.getLineAndCharacterOfPosition(
    node.getStart(sourceFile),
  );
  return { line: line + 1, column: character + 1 };
}

function hasEyebrowToken(text: string): boolean {
  return text.split(/\s+/).includes("eyebrow");
}

function collectClassNameEyebrowViolations(
  sourceFile: ts.SourceFile,
  attr: ts.JsxAttribute,
  relativePath: string,
  findings: PatternFinding[],
) {
  if (!attr.initializer) {
    return;
  }

  const visitTextNode = (node: ts.Node) => {
    if (ts.isConditionalExpression(node)) {
      // Only inspect the resulting className branches, not the condition expression.
      visitTextNode(node.whenTrue);
      visitTextNode(node.whenFalse);
      return;
    }
    if (
      ts.isBinaryExpression(node) &&
      (node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ||
        node.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
        node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken)
    ) {
      if (node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) {
        visitTextNode(node.right);
        return;
      }
      visitTextNode(node.left);
      visitTextNode(node.right);
      return;
    }
    if (
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node)
    ) {
      if (hasEyebrowToken(node.text)) {
        const pos = positionOf(sourceFile, node);
        findings.push({
          ...pos,
          message:
            'JSX className must not use the removed ".eyebrow" class; use explicit typography utilities instead.',
          path: relativePath,
          rule: "no-eyebrow-class",
        });
      }
      return;
    }
    ts.forEachChild(node, visitTextNode);
  };

  visitTextNode(attr.initializer);
}

function unwrapExpression(expr: ts.Expression): ts.Expression {
  let current = expr;
  while (
    ts.isParenthesizedExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isSatisfiesExpression(current)
  ) {
    current = current.expression;
  }
  return current;
}

function isNavigateCall(node: ts.CallExpression): boolean {
  if (ts.isIdentifier(node.expression)) {
    return node.expression.text === "navigate";
  }
  if (ts.isPropertyAccessExpression(node.expression)) {
    return node.expression.name.text === "navigate";
  }
  return false;
}

function objectHasProperty(
  objectLiteral: ts.ObjectLiteralExpression,
  propertyName: string,
): boolean {
  for (const prop of objectLiteral.properties) {
    if (ts.isShorthandPropertyAssignment(prop)) {
      if (prop.name.text === propertyName) {
        return true;
      }
      continue;
    }
    if (ts.isPropertyAssignment(prop)) {
      if (
        (ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name)) &&
        prop.name.text === propertyName
      ) {
        return true;
      }
    }
  }
  return false;
}

function isEvalCall(node: ts.CallExpression): boolean {
  if (ts.isIdentifier(node.expression)) {
    return node.expression.text === "eval";
  }
  if (
    ts.isPropertyAccessExpression(node.expression) &&
    node.expression.name.text === "eval" &&
    ts.isIdentifier(node.expression.expression) &&
    GLOBAL_EVAL_RECEIVERS.has(node.expression.expression.text)
  ) {
    return true;
  }
  return false;
}

export function scanSourceCode(
  sourceText: string,
  relativePath: string,
  options: { checkWebRules: boolean },
): PatternFinding[] {
  const scriptKind = relativePath.endsWith(".tsx")
    ? ts.ScriptKind.TSX
    : ts.ScriptKind.TS;
  const sourceFile = ts.createSourceFile(
    relativePath,
    sourceText,
    ts.ScriptTarget.Latest,
    true,
    scriptKind,
  );
  const findings: PatternFinding[] = [];

  const visit = (node: ts.Node) => {
    if (ts.isJsxAttribute(node)) {
      const attrName = node.name.getText(sourceFile);
      if (attrName === "dangerouslySetInnerHTML") {
        const pos = positionOf(sourceFile, node);
        findings.push({
          ...pos,
          message: "dangerouslySetInnerHTML is forbidden in web and UI code.",
          path: relativePath,
          rule: "no-dangerously-set-inner-html",
        });
      } else if (options.checkWebRules && attrName === "className") {
        collectClassNameEyebrowViolations(
          sourceFile,
          node,
          relativePath,
          findings,
        );
      }
    }

    if (
      (ts.isPropertyAssignment(node) ||
        ts.isShorthandPropertyAssignment(node)) &&
      ((ts.isIdentifier(node.name) &&
        node.name.text === "dangerouslySetInnerHTML") ||
        (ts.isStringLiteral(node.name) &&
          node.name.text === "dangerouslySetInnerHTML"))
    ) {
      const pos = positionOf(sourceFile, node);
      findings.push({
        ...pos,
        message: "dangerouslySetInnerHTML is forbidden in web and UI code.",
        path: relativePath,
        rule: "no-dangerously-set-inner-html",
      });
    }

    if (
      ts.isPropertyAccessExpression(node) &&
      node.name.text === "dangerouslySetInnerHTML"
    ) {
      const pos = positionOf(sourceFile, node);
      findings.push({
        ...pos,
        message: "dangerouslySetInnerHTML is forbidden in web and UI code.",
        path: relativePath,
        rule: "no-dangerously-set-inner-html",
      });
    }

    if (ts.isCallExpression(node)) {
      if (isEvalCall(node)) {
        const pos = positionOf(sourceFile, node);
        findings.push({
          ...pos,
          message: "eval() is forbidden in web and UI code.",
          path: relativePath,
          rule: "no-eval",
        });
      }

      if (
        options.checkWebRules &&
        isNavigateCall(node) &&
        node.arguments.length > 0
      ) {
        const firstArg = unwrapExpression(node.arguments[0]);
        if (
          ts.isObjectLiteralExpression(firstArg) &&
          !objectHasProperty(firstArg, "resetScroll")
        ) {
          const pos = positionOf(sourceFile, node);
          findings.push({
            ...pos,
            message:
              'navigate({...}) must explicitly specify "resetScroll" (false for in-view updates, true for top-level route/view switches).',
            path: relativePath,
            rule: "navigate-requires-reset-scroll",
          });
        }
      }
    }

    ts.forEachChild(node, visit);
  };

  visit(sourceFile);
  return findings;
}

export function checkWebTsconfigIncludesE2e(
  tsconfigRaw: string,
  relativePath = "apps/web/tsconfig.json",
): PatternFinding[] {
  const result = ts.parseConfigFileTextToJson(relativePath, tsconfigRaw);
  if (result.error) {
    const message = ts.flattenDiagnosticMessageText(
      result.error.messageText,
      "\n",
    );
    return [
      {
        column: 1,
        line: 1,
        message: `Failed to parse ${relativePath}: ${message}`,
        path: relativePath,
        rule: "web-tsconfig-includes-e2e",
      },
    ];
  }
  const parsed = (result.config ?? {}) as { include?: unknown };

  const includes = Array.isArray(parsed.include) ? parsed.include : [];
  if (!includes.includes("e2e/**/*.ts")) {
    return [
      {
        column: 1,
        line: 1,
        message: `${relativePath} must include "e2e/**/*.ts" so Playwright specs are type-checked.`,
        path: relativePath,
        rule: "web-tsconfig-includes-e2e",
      },
    ];
  }

  return [];
}

function* walkSourceFiles(directory: string): Generator<string> {
  if (!existsSync(directory)) {
    return;
  }
  for (const entry of readdirSync(directory)) {
    const fullPath = path.join(directory, entry);
    const stats = statSync(fullPath);
    if (stats.isDirectory()) {
      yield* walkSourceFiles(fullPath);
    } else if (
      stats.isFile() &&
      SOURCE_EXTENSIONS.has(path.extname(fullPath))
    ) {
      yield fullPath;
    }
  }
}

function runRepoPatternCheck() {
  const root = process.cwd();
  const findings: PatternFinding[] = [];

  const targets = [
    { dir: path.join(root, "apps/web/src"), checkWebRules: true },
    { dir: path.join(root, "packages/ui/src"), checkWebRules: false },
  ];

  let scannedCount = 0;
  for (const target of targets) {
    for (const fullPath of walkSourceFiles(target.dir)) {
      const relativePath = toPosix(path.relative(root, fullPath));
      if (IGNORED_FILES.has(relativePath)) {
        continue;
      }
      scannedCount += 1;
      const sourceText = readFileSync(fullPath, "utf8");
      findings.push(
        ...scanSourceCode(sourceText, relativePath, {
          checkWebRules: target.checkWebRules,
        }),
      );
    }
  }

  const webTsconfigPath = path.join(root, "apps/web/tsconfig.json");
  if (!existsSync(webTsconfigPath)) {
    findings.push({
      column: 1,
      line: 1,
      message: "Missing apps/web/tsconfig.json.",
      path: "apps/web/tsconfig.json",
      rule: "web-tsconfig-includes-e2e",
    });
  } else {
    findings.push(
      ...checkWebTsconfigIncludesE2e(readFileSync(webTsconfigPath, "utf8")),
    );
  }

  if (findings.length > 0) {
    console.error("Repository pattern check failed:");
    for (const finding of findings) {
      console.error(
        `${finding.path}:${finding.line}:${finding.column} [${finding.rule}] ${finding.message}`,
      );
    }
    process.exit(1);
  }

  console.log(
    `Repository pattern check passed (${scannedCount} files scanned).`,
  );
}

function assert(condition: boolean, message: string): void {
  if (!condition) {
    throw new Error(`Repo pattern self-test failed: ${message}`);
  }
}

function runSelfTest() {
  const eyebrowStatic = scanSourceCode(
    'export const A = () => <p className="eyebrow">Hi</p>;',
    "apps/web/src/test.tsx",
    { checkWebRules: true },
  );
  assert(
    eyebrowStatic.some((f) => f.rule === "no-eyebrow-class"),
    "flags static className='eyebrow'",
  );

  const eyebrowHelper = scanSourceCode(
    'export const A = () => <p className={cn("text-xs eyebrow")}>Hi</p>;',
    "apps/web/src/test.tsx",
    { checkWebRules: true },
  );
  assert(
    eyebrowHelper.some((f) => f.rule === "no-eyebrow-class"),
    "flags cn('text-xs eyebrow')",
  );

  const eyebrowCommentSafe = scanSourceCode(
    '// .eyebrow is removed\nexport const A = () => <p className="my-eyebrow-icon">Hi</p>;',
    "apps/web/src/test.tsx",
    { checkWebRules: true },
  );
  assert(
    eyebrowCommentSafe.length === 0,
    "ignores comments and non-eyebrow class tokens",
  );

  const eyebrowConditionSafe = scanSourceCode(
    'export const A = ({ variant }: { variant: string }) => <p className={variant === "eyebrow" ? "text-xs" : "text-sm"}>Hi</p>;',
    "apps/web/src/test.tsx",
    { checkWebRules: true },
  );
  assert(
    eyebrowConditionSafe.length === 0,
    "ignores condition string literals inside className ternaries",
  );

  const navMissing = scanSourceCode(
    'void navigate({ to: "/", search: { view: "recall" } } as const);',
    "apps/web/src/test.tsx",
    { checkWebRules: true },
  );
  assert(
    navMissing.some((f) => f.rule === "navigate-requires-reset-scroll"),
    "flags navigate({} as const) missing resetScroll",
  );

  const navWithTrueAndFalse = scanSourceCode(
    'void navigate({ to: "/", resetScroll: false });\nvoid navigate({ to: "/", resetScroll: true });\nvoid router.navigate({ to: "/", resetScroll: nextView !== view });',
    "apps/web/src/test.tsx",
    { checkWebRules: true },
  );
  assert(
    navWithTrueAndFalse.length === 0,
    "allows explicit resetScroll true, false, or expression",
  );

  const dangerousHtml = scanSourceCode(
    'export const A = () => <div dangerouslySetInnerHTML={{ __html: "" }} />;',
    "packages/ui/src/test.tsx",
    { checkWebRules: false },
  );
  assert(
    dangerousHtml.some((f) => f.rule === "no-dangerously-set-inner-html"),
    "flags dangerouslySetInnerHTML in packages/ui/src",
  );

  const evalCall = scanSourceCode(
    "export function run(x: string) { return eval(x); }",
    "packages/ui/src/test.ts",
    { checkWebRules: false },
  );
  assert(
    evalCall.some((f) => f.rule === "no-eval"),
    "flags eval() in packages/ui/src",
  );

  const globalEvalCall = scanSourceCode(
    "export function run(x: string) { return globalThis.eval(x); }",
    "apps/web/src/test.ts",
    { checkWebRules: true },
  );
  assert(
    globalEvalCall.some((f) => f.rule === "no-eval"),
    "flags globalThis.eval()",
  );

  const tsconfigMissing = checkWebTsconfigIncludesE2e(
    JSON.stringify({ include: ["src/**/*.ts"] }),
  );
  assert(
    tsconfigMissing.some((f) => f.rule === "web-tsconfig-includes-e2e"),
    "flags tsconfig missing e2e/**/*.ts",
  );

  const tsconfigOk = checkWebTsconfigIncludesE2e(
    '// JSONC comment allowed\n{ "include": ["src/**/*.ts", "e2e/**/*.ts",] }',
  );
  assert(
    tsconfigOk.length === 0,
    "accepts JSONC tsconfig including e2e/**/*.ts",
  );

  console.log("Repository pattern check self-test passed.");
}

if (import.meta.main) {
  if (process.argv.includes("--self-test")) {
    runSelfTest();
  } else {
    runRepoPatternCheck();
  }
}
