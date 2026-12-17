// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { buildLinkAnnotations } from "./link-annotations.mjs";
import {
  attachRouteCMatrixContentAssetLinkAnnotations,
  attachRouteCProviderSemanticMarkdownLinkAnnotationsForContent,
  buildRouteCMatrixContentAssetLinkAnnotations,
  shouldAnnotateRouteCProviderSemanticMarkdownLinks,
} from "./routec-link-annotation-policy.mjs";

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  PASS  ${name}`);
  } catch (error) {
    failed += 1;
    console.log(`  FAIL  ${name}`);
    console.log(`        ${error.message}`);
  }
}

function assert(condition, message) {
  if (!condition) throw new Error(message || "Assertion failed");
}

function annotationFor(annotations, rawText) {
  return annotations.find((entry) => entry.raw_text === rawText);
}

function assertFilePreviewAnnotation(annotation, expectedRawText, expectedPath) {
  assert(annotation, `expected file annotation for ${expectedRawText}`);
  assert(
    annotation.kind === "file_preview_link",
    `expected file_preview_link for ${expectedRawText}, got ${JSON.stringify(annotation)}`
  );
  assert(
    annotation.open_mode === "file_preview",
    `expected file_preview open_mode for ${expectedRawText}, got ${JSON.stringify(annotation)}`
  );
  assert(
    annotation.target.startsWith("/app/file-preview?"),
    `expected file-preview target for ${expectedRawText}, got ${annotation.target}`
  );
  assert(
    annotation.target.includes(encodeURIComponent(realpathSync(expectedPath))),
    `expected target to include ${expectedPath}, got ${annotation.target}`
  );
  assertLocalPathDisclosureFields(annotation, expectedRawText);
}

function assertDirectoryAnnotation(annotation, expectedRawText, expectedPath) {
  assert(annotation, `expected directory annotation for ${expectedRawText}`);
  assert(
    annotation.kind === "directory_link",
    `expected directory_link for ${expectedRawText}, got ${JSON.stringify(annotation)}`
  );
  assert(
    annotation.open_mode === "explorer",
    `expected explorer open_mode for ${expectedRawText}, got ${JSON.stringify(annotation)}`
  );
  assert(
    annotation.target.startsWith("/app/explorer?"),
    `expected explorer target for ${expectedRawText}, got ${annotation.target}`
  );
  assert(
    annotation.target.includes(encodeURIComponent(realpathSync(expectedPath))),
    `expected target to include ${expectedPath}, got ${annotation.target}`
  );
  assertLocalPathDisclosureFields(annotation, expectedRawText);
}

function assertUnsupportedLocalPathAnnotation(annotation, expectedRawText, expectedDisplayText) {
  assert(annotation, `expected unsupported local path annotation for ${expectedRawText}`);
  assert(
    annotation.kind === "unsupported_local_path",
    `expected unsupported_local_path for ${expectedRawText}, got ${JSON.stringify(annotation)}`
  );
  assert(
    annotation.open_mode === "unsupported",
    `expected unsupported open_mode for ${expectedRawText}, got ${JSON.stringify(annotation)}`
  );
  assert(
    annotation.target.startsWith("/app/unsupported-local-path?"),
    `expected unsupported diagnostic target for ${expectedRawText}, got ${annotation.target}`
  );
  assert(
    annotation.display_text === expectedDisplayText,
    `expected unsupported display_text ${expectedDisplayText}, got ${JSON.stringify(annotation)}`
  );
  assert(
    annotation.path_display_text === expectedDisplayText &&
      annotation.path_display_kind === "unsupported_local_path",
    `expected unsupported path display fields for ${expectedRawText}, got ${JSON.stringify(annotation)}`
  );
}

function assertLocalPathDisclosureFields(annotation, expectedRawText) {
  assert(
    typeof annotation.collapsed_display_text === "string" &&
      annotation.collapsed_display_text.length > 0,
    `expected collapsed_display_text for ${expectedRawText}, got ${JSON.stringify(annotation)}`
  );
  assert(
    typeof annotation.path_display_text === "string" &&
      annotation.path_display_text.length > 0,
    `expected path_display_text for ${expectedRawText}, got ${JSON.stringify(annotation)}`
  );
  assert(
    ["agent_relative", "absolute", "markdown_label_preserved"].includes(
      annotation.path_display_kind
    ),
    `expected supported path_display_kind for ${expectedRawText}, got ${JSON.stringify(annotation)}`
  );
  assert(
    annotation.display_text === annotation.collapsed_display_text,
    `expected display_text to match collapsed_display_text for ${expectedRawText}, got ${JSON.stringify(annotation)}`
  );
}

test("buildLinkAnnotations ignores malformed and overlong absolute path candidates while preserving valid links", () => {
  const tempAgentFolder = mkdtempSync(join(tmpdir(), "oysterun-link-annotations-"));
  try {
    const canonicalAgentFolder = realpathSync(tempAgentFolder);
    const malformedAbsoluteToken = `${canonicalAgentFolder}/prompts/implementation_reports/20260420_6_stable_telegram_phase4_semantics_real_host_media/{verification_plan.md,implementation_plan.md,verification_report.md,implementation_report.md}'\\",\\"query\\":\\"shell|bottom|anchor|jump-to-bottom|jump-to-latest|PHASE4_HARNESS_STABILITY_GAP|stop\\",\\"path\\":\\"{verification_plan.md,implementation_plan.md,verification_report.md,implementation_report.md'`;
    const overlongAbsoluteToken = `/${"deep/".repeat(900)}notes.md`;

    mkdirSync(join(tempAgentFolder, "docs"), { recursive: true });
    writeFileSync(join(tempAgentFolder, "docs", "notes.md"), "# Notes\n");

    const annotations = buildLinkAnnotations({
      text: `Read docs/notes.md and https://example.com/demo but ignore docs/missing.md ${malformedAbsoluteToken} ${overlongAbsoluteToken}`,
      agentId: "agent-links",
      agentRoot: tempAgentFolder,
    });

    assert(Array.isArray(annotations), "expected annotations array");
    assert(annotations.length === 2, `expected 2 annotations, got ${annotations.length}`);

    const fileLink = annotations.find((entry) => entry.target.startsWith("/app/file-preview?"));
    const externalLink = annotations.find((entry) => entry.target === "https://example.com/demo");

    assert(fileLink?.raw_text === "docs/notes.md", `expected file link raw_text docs/notes.md, got ${JSON.stringify(fileLink)}`);
    assert(fileLink?.target.includes(encodeURIComponent(realpathSync(join(tempAgentFolder, "docs", "notes.md")))), `unexpected file preview target ${fileLink?.target}`);
    assert(externalLink?.source === "plain_http", `expected external link from plain_http, got ${JSON.stringify(externalLink)}`);
    assert(!annotations.some((entry) => entry.raw_text === "docs/missing.md"), "missing path should not become a link");
    assert(!annotations.some((entry) => entry.raw_text === malformedAbsoluteToken), "malformed absolute token should not become a link");
    assert(!annotations.some((entry) => entry.raw_text === overlongAbsoluteToken), "overlong absolute token should not become a link");
  } finally {
    rmSync(tempAgentFolder, { recursive: true, force: true });
  }
});

test("buildLinkAnnotations classifies files, directories, sites, external URLs, and .oysterun/site source assets", () => {
  const tempAgentFolder = mkdtempSync(join(tmpdir(), "oysterun-link-annotations-"));
  try {
    mkdirSync(join(tempAgentFolder, "docs", "reports"), { recursive: true });
    mkdirSync(join(tempAgentFolder, ".oysterun", "site"), { recursive: true });
    writeFileSync(join(tempAgentFolder, "docs", "notes.md"), "# Notes\n");
    writeFileSync(join(tempAgentFolder, ".oysterun", "config.json"), JSON.stringify({
      web: {
        root: ".oysterun/site",
        access: "owner_only",
      },
    }));
    writeFileSync(
      join(tempAgentFolder, ".oysterun", "site", "index.html"),
      "<!doctype html><html><body>site</body></html>\n"
    );

    const annotations = buildLinkAnnotations({
      text: [
        "File docs/notes.md",
        "Folder docs/reports/",
        "Source .oysterun/site/index.html",
        "Site /sites/agent-links/",
        "External https://example.com/docs",
      ].join("\n"),
      agentId: "agent-links",
      agentRoot: tempAgentFolder,
      resolveAgentFolderForSite: (agentId) =>
        agentId === "agent-links" ? tempAgentFolder : null,
    });

    assert(annotations.length === 5, `expected 5 annotations, got ${JSON.stringify(annotations)}`);
    assertFilePreviewAnnotation(
      annotationFor(annotations, "docs/notes.md"),
      "docs/notes.md",
      join(tempAgentFolder, "docs", "notes.md")
    );
    assertDirectoryAnnotation(
      annotationFor(annotations, "docs/reports/"),
      "docs/reports/",
      join(tempAgentFolder, "docs", "reports")
    );
    assertFilePreviewAnnotation(
      annotationFor(annotations, ".oysterun/site/index.html"),
      ".oysterun/site/index.html",
      join(tempAgentFolder, ".oysterun", "site", "index.html")
    );

    const siteLink = annotationFor(annotations, "/sites/agent-links/");
    assert(siteLink?.kind === "browser_link", `expected browser_link site baseline, got ${JSON.stringify(siteLink)}`);
    assert(siteLink?.open_mode === "browser", `expected browser open_mode, got ${JSON.stringify(siteLink)}`);
    assert(siteLink?.target === "/sites/agent-links/", `unexpected site target ${siteLink?.target}`);

    const externalLink = annotationFor(annotations, "https://example.com/docs");
    assert(externalLink?.kind === "external_url", `expected external_url, got ${JSON.stringify(externalLink)}`);
    assert(externalLink?.open_mode === "external", `expected external open_mode, got ${JSON.stringify(externalLink)}`);
  } finally {
    rmSync(tempAgentFolder, { recursive: true, force: true });
  }
});

test("buildLinkAnnotations classifies markdown /sites links through the site resolver without promoting deliverables", () => {
  const tempAgentFolder = mkdtempSync(join(tmpdir(), "oysterun-link-annotations-"));
  try {
    mkdirSync(join(tempAgentFolder, "docs"), { recursive: true });
    mkdirSync(join(tempAgentFolder, "docs", "reports"), { recursive: true });
    mkdirSync(join(tempAgentFolder, ".oysterun", "site", "reports"), { recursive: true });
    writeFileSync(join(tempAgentFolder, "docs", "notes.md"), "# Notes\n");
    writeFileSync(join(tempAgentFolder, "docs", "reports", "README.md"), "# Reports\n");
    writeFileSync(join(tempAgentFolder, ".oysterun", "config.json"), JSON.stringify({
      web: {
        root: ".oysterun/site",
        access: "owner_only",
      },
    }));
    writeFileSync(
      join(tempAgentFolder, ".oysterun", "site", "index.html"),
      "<!doctype html><html><body>site</body></html>\n"
    );
    writeFileSync(
      join(tempAgentFolder, ".oysterun", "site", "reports", "alpha.html"),
      "<!doctype html><html><body>alpha</body></html>\n"
    );

    const annotations = buildLinkAnnotations({
      text: [
        "Plain /sites/agent-links/reports/alpha.html",
        "[Site report](/sites/agent-links/reports/alpha.html)",
        "[Site home](/sites/agent-links/)",
        "[Source asset](.oysterun/site/index.html)",
        "Source .oysterun/site/index.html",
        "Legacy /deliverables/agent-links/reports/alpha.html",
        "[Legacy](/deliverables/agent-links/reports/alpha.html)",
        "[External](https://example.com/docs)",
      ].join("\n"),
      agentId: "agent-links",
      agentRoot: tempAgentFolder,
      resolveAgentFolderForSite: (agentId) =>
        agentId === "agent-links" ? tempAgentFolder : null,
    });

    const plainSite = annotationFor(annotations, "/sites/agent-links/reports/alpha.html");
    assert(plainSite?.kind === "browser_link", `expected plain /sites browser_link, got ${JSON.stringify(plainSite)}`);
    assert(plainSite?.source === "plain_path", `expected plain /sites source plain_path, got ${JSON.stringify(plainSite)}`);
    assert(plainSite?.target === "/sites/agent-links/reports/alpha.html", `unexpected plain /sites target ${plainSite?.target}`);

    const markdownSite = annotationFor(annotations, "[Site report](/sites/agent-links/reports/alpha.html)");
    assert(markdownSite?.kind === "browser_link", `expected markdown /sites browser_link, got ${JSON.stringify(markdownSite)}`);
    assert(markdownSite?.source === "markdown_link", `expected markdown /sites source markdown_link, got ${JSON.stringify(markdownSite)}`);
    assert(markdownSite?.display_text === "Site report", `expected markdown /sites label preservation, got ${JSON.stringify(markdownSite)}`);
    assert(markdownSite?.target === plainSite?.target, `expected markdown /sites target to match plain target, got ${JSON.stringify(markdownSite)}`);

    const markdownHome = annotationFor(annotations, "[Site home](/sites/agent-links/)");
    assert(markdownHome?.kind === "browser_link", `expected markdown /sites home browser_link, got ${JSON.stringify(markdownHome)}`);
    assert(markdownHome?.target === "/sites/agent-links/", `unexpected markdown /sites home target ${markdownHome?.target}`);

    assertFilePreviewAnnotation(
      annotationFor(annotations, "[Source asset](.oysterun/site/index.html)"),
      "[Source asset](.oysterun/site/index.html)",
      join(tempAgentFolder, ".oysterun", "site", "index.html")
    );
    assertFilePreviewAnnotation(
      annotationFor(annotations, ".oysterun/site/index.html"),
      ".oysterun/site/index.html",
      join(tempAgentFolder, ".oysterun", "site", "index.html")
    );

    assert(
      !annotations.some((entry) => String(entry.target || "").startsWith("/deliverables/")),
      `deliverables must not become product site annotations, got ${JSON.stringify(annotations)}`
    );
    assert(
      !annotationFor(annotations, "[Legacy](/deliverables/agent-links/reports/alpha.html)"),
      `markdown deliverables must not be annotated, got ${JSON.stringify(annotations)}`
    );
    assert(
      !annotations.some((entry) => entry.target === "https://example.com/docs"),
      "external markdown href should remain baseline markdown"
    );
  } finally {
    rmSync(tempAgentFolder, { recursive: true, force: true });
  }
});

test("buildLinkAnnotations resolves relative, parent-relative, absolute, missing, and host-scoped local paths", () => {
  const tempRoot = mkdtempSync(join(tmpdir(), "oysterun-link-annotations-"));
  try {
    const agentRoot = join(tempRoot, "agent");
    const outsideRoot = join(tempRoot, "outside");
    mkdirSync(join(agentRoot, "docs", "current"), { recursive: true });
    mkdirSync(join(agentRoot, "docs", "sibling-dir"), { recursive: true });
    mkdirSync(join(agentRoot, "absolute-dir"), { recursive: true });
    mkdirSync(outsideRoot, { recursive: true });
    writeFileSync(join(agentRoot, "docs", "current", "README.md"), "# Source\n");
    writeFileSync(join(agentRoot, "docs", "current", "local.md"), "# Local\n");
    writeFileSync(join(agentRoot, "docs", "sibling.md"), "# Sibling\n");
    writeFileSync(join(agentRoot, "absolute.md"), "# Absolute\n");
    writeFileSync(join(outsideRoot, "secret.md"), "# Secret\n");

    const sourceFilePath = join(agentRoot, "docs", "current", "README.md");
    const allowedAbsoluteFile = join(agentRoot, "absolute.md");
    const allowedAbsoluteDirectory = join(agentRoot, "absolute-dir");
    const outsideAbsoluteFile = join(outsideRoot, "secret.md");
    const annotations = buildLinkAnnotations({
      text: [
        "Relative file ./local.md",
        "Relative directory ../sibling-dir/",
        "Parent file ../sibling.md",
        `Absolute file ${allowedAbsoluteFile}`,
        `Absolute directory ${allowedAbsoluteDirectory}`,
        `Outside absolute ${outsideAbsoluteFile}`,
        "Missing docs/missing.md",
      ].join("\n"),
      agentId: "agent-links",
      agentRoot,
      sourceFilePath,
    });

    assertFilePreviewAnnotation(
      annotationFor(annotations, "./local.md"),
      "./local.md",
      join(agentRoot, "docs", "current", "local.md")
    );
    assertDirectoryAnnotation(
      annotationFor(annotations, "../sibling-dir/"),
      "../sibling-dir/",
      join(agentRoot, "docs", "sibling-dir")
    );
    assertFilePreviewAnnotation(
      annotationFor(annotations, "../sibling.md"),
      "../sibling.md",
      join(agentRoot, "docs", "sibling.md")
    );
    assertFilePreviewAnnotation(
      annotationFor(annotations, allowedAbsoluteFile),
      allowedAbsoluteFile,
      allowedAbsoluteFile
    );
    assertDirectoryAnnotation(
      annotationFor(annotations, allowedAbsoluteDirectory),
      allowedAbsoluteDirectory,
      allowedAbsoluteDirectory
    );

    const outside = annotationFor(annotations, outsideAbsoluteFile);
    assertFilePreviewAnnotation(outside, outsideAbsoluteFile, outsideAbsoluteFile);
    assert(
      outside.path_display_kind === "absolute" &&
        outside.path_display_text === realpathSync(outsideAbsoluteFile),
      `expected host-scoped outside file to reveal absolute display path, got ${JSON.stringify(outside)}`
    );
    assert(!annotationFor(annotations, "docs/missing.md"), "missing path should not become a fresh annotation");
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test("buildLinkAnnotations keeps host-scoped absolute asset paths independent of allowed readable roots", () => {
  const tempRoot = mkdtempSync(join(tmpdir(), "oysterun-link-annotations-"));
  try {
    const agentRoot = join(tempRoot, "agent");
    const readableRoot = join(tempRoot, "readable");
    const outsideRoot = join(tempRoot, "outside");
    mkdirSync(agentRoot, { recursive: true });
    mkdirSync(join(readableRoot, "docs"), { recursive: true });
    mkdirSync(join(outsideRoot, "docs"), { recursive: true });
    writeFileSync(join(readableRoot, "README.md"), "# Readable\n");
    writeFileSync(join(readableRoot, "docs", "index.md"), "# Docs\n");
    writeFileSync(join(outsideRoot, "docs", "secret.md"), "# Secret\n");

    const readableFile = join(readableRoot, "README.md");
    const readableDirectory = join(readableRoot, "docs");
    const outsideDirectory = join(outsideRoot, "docs");
    const outsideFile = join(outsideRoot, "docs", "secret.md");
    const annotations = buildLinkAnnotations({
      text: [
        `Plain file ${readableFile}`,
        `Plain directory ${readableDirectory}`,
        `[Readable Label](${readableFile})`,
        `[Docs Label](${readableDirectory})`,
        `[Preview Label](/app/file-preview?path=${encodeURIComponent(readableFile)})`,
        `Outside directory ${outsideDirectory}`,
        `Outside ${outsideFile}`,
      ].join("\n"),
      agentId: "agent-links",
      agentRoot,
      allowedRoots: [readableRoot],
      includeAppFilePreviewMarkdown: true,
    });

    assertFilePreviewAnnotation(
      annotationFor(annotations, readableFile),
      readableFile,
      readableFile
    );
    assertDirectoryAnnotation(
      annotationFor(annotations, readableDirectory),
      readableDirectory,
      readableDirectory
    );

    const readableLabel = annotationFor(annotations, `[Readable Label](${readableFile})`);
    assert(
      readableLabel?.display_text === "Readable Label" &&
        readableLabel?.path_display_text === realpathSync(readableFile) &&
        readableLabel?.path_display_kind === "markdown_label_preserved",
      `expected readable-root file label to collapse to preserved markdown label with absolute reveal, got ${JSON.stringify(readableLabel)}`
    );
    assertFilePreviewAnnotation(readableLabel, `[Readable Label](${readableFile})`, readableFile);

    const docsLabel = annotationFor(annotations, `[Docs Label](${readableDirectory})`);
    assert(docsLabel?.display_text === "Docs Label", `expected markdown directory label preservation, got ${JSON.stringify(docsLabel)}`);
    assertDirectoryAnnotation(docsLabel, `[Docs Label](${readableDirectory})`, readableDirectory);

    const previewLabel = annotationFor(
      annotations,
      `[Preview Label](/app/file-preview?path=${encodeURIComponent(readableFile)})`
    );
    assert(
      previewLabel?.display_text === "Preview Label" &&
        previewLabel?.path_display_text === realpathSync(readableFile) &&
        previewLabel?.path_display_kind === "markdown_label_preserved",
      `expected app preview file label to collapse to preserved markdown label with absolute reveal, got ${JSON.stringify(previewLabel)}`
    );
    assertFilePreviewAnnotation(
      previewLabel,
      `[Preview Label](/app/file-preview?path=${encodeURIComponent(readableFile)})`,
      readableFile
    );

    const outside = annotationFor(annotations, outsideFile);
    assertFilePreviewAnnotation(outside, outsideFile, outsideFile);
    assert(
      outside.path_display_kind === "absolute" &&
        outside.path_display_text === realpathSync(outsideFile),
      `expected outside file to remain clickable without allowed-root membership, got ${JSON.stringify(outside)}`
    );
    const outsideDirectoryAnnotation = annotationFor(annotations, outsideDirectory);
    assertDirectoryAnnotation(outsideDirectoryAnnotation, outsideDirectory, outsideDirectory);
    assert(
      outsideDirectoryAnnotation.path_display_kind === "absolute" &&
        outsideDirectoryAnnotation.path_display_text === realpathSync(outsideDirectory),
      `expected outside directory to remain clickable without allowed-root membership, got ${JSON.stringify(outsideDirectoryAnnotation)}`
    );
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test("buildLinkAnnotations normalizes markdown local asset hrefs and file labels", () => {
  const tempAgentFolder = mkdtempSync(join(tmpdir(), "oysterun-link-annotations-"));
  try {
    mkdirSync(join(tempAgentFolder, "docs", "reports"), { recursive: true });
    writeFileSync(join(tempAgentFolder, "docs", "notes.md"), "# Notes\n");

    const existingPreviewTarget = `/app/file-preview?path=${encodeURIComponent(
      join(tempAgentFolder, "docs", "notes.md")
    )}&mode=rendered`;
    const annotations = buildLinkAnnotations({
      text: [
        "[notes](docs/notes.md)",
        "[folder](docs/reports/)",
        `[preview](${existingPreviewTarget})`,
        "[external](https://example.com/docs)",
      ].join("\n"),
      agentId: "agent-links",
      agentRoot: tempAgentFolder,
    });

    assert(annotations.length === 2, `expected 2 local markdown annotations, got ${JSON.stringify(annotations)}`);
    const notesLink = annotationFor(annotations, "[notes](docs/notes.md)");
    assert(notesLink?.source === "markdown_link", `expected markdown source, got ${JSON.stringify(notesLink)}`);
    assert(
      notesLink?.display_text === "notes" &&
        notesLink?.collapsed_display_text === "notes" &&
        notesLink?.path_display_text === "docs/notes.md" &&
        notesLink?.path_display_kind === "markdown_label_preserved",
      `expected preserved markdown notes label with relative reveal, got ${JSON.stringify(notesLink)}`
    );
    assertFilePreviewAnnotation(notesLink, "[notes](docs/notes.md)", join(tempAgentFolder, "docs", "notes.md"));

    const folderLink = annotationFor(annotations, "[folder](docs/reports/)");
    assert(folderLink?.source === "markdown_link", `expected markdown source, got ${JSON.stringify(folderLink)}`);
    assert(folderLink?.display_text === "folder", `expected folder label, got ${JSON.stringify(folderLink)}`);
    assertDirectoryAnnotation(folderLink, "[folder](docs/reports/)", join(tempAgentFolder, "docs", "reports"));

    assert(!annotationFor(annotations, "[preview]"), "existing product preview markdown link should remain baseline markdown");
    assert(!annotations.some((entry) => entry.target === "https://example.com/docs"), "external markdown href should remain markdown baseline");

    const chatAnnotations = buildLinkAnnotations({
      text: `[preview](${existingPreviewTarget})`,
      agentId: "agent-links",
      agentRoot: tempAgentFolder,
      includeAppFilePreviewMarkdown: true,
    });
    assert(
      chatAnnotations.length === 1,
      `expected one chat product preview markdown annotation, got ${JSON.stringify(chatAnnotations)}`
    );
    const previewLink = annotationFor(chatAnnotations, `[preview](${existingPreviewTarget})`);
    assert(
      previewLink?.source === "markdown_link" &&
        previewLink.display_text === "preview" &&
        previewLink.path_display_text === "docs/notes.md" &&
        previewLink.path_display_kind === "markdown_label_preserved",
      `expected chat markdown preview preserved label with relative reveal, got ${JSON.stringify(previewLink)}`
    );
    assertFilePreviewAnnotation(
      previewLink,
      `[preview](${existingPreviewTarget})`,
      join(tempAgentFolder, "docs", "notes.md")
    );
  } finally {
    rmSync(tempAgentFolder, { recursive: true, force: true });
  }
});

test("buildLinkAnnotations supports local file markdown links with line suffixes", () => {
  const tempRoot = mkdtempSync(join(tmpdir(), "oysterun-link-line-suffix-"));
  try {
    const agentRoot = join(tempRoot, "agent");
    const outsideRoot = join(tempRoot, "outside");
    mkdirSync(join(agentRoot, "docs"), { recursive: true });
    mkdirSync(outsideRoot, { recursive: true });
    const notesPath = join(agentRoot, "docs", "notes.md");
    const outsidePath = join(outsideRoot, "report.md");
    writeFileSync(notesPath, "# Notes\n");
    writeFileSync(outsidePath, "# Report\n");

    const existingPreviewTarget = `/app/file-preview?path=${encodeURIComponent(`${notesPath}:9`)}&mode=rendered`;
    const annotations = buildLinkAnnotations({
      text: [
        "[Short Label](docs/notes.md:12)",
        `Plain ${notesPath}:3`,
        `[Outside](${outsidePath}:7)`,
        `[Preview](${existingPreviewTarget})`,
      ].join("\n"),
      agentId: "agent-links",
      agentRoot,
      allowedRoots: [outsideRoot],
      includeAppFilePreviewMarkdown: true,
    });

    const markdownLine = annotationFor(annotations, "[Short Label](docs/notes.md:12)");
    assertFilePreviewAnnotation(markdownLine, "[Short Label](docs/notes.md:12)", notesPath);
    assert(
      markdownLine.display_text === "Short Label" &&
        markdownLine.path_display_text === "docs/notes.md:12" &&
        markdownLine.path_display_kind === "markdown_label_preserved",
      `expected preserved markdown label with relative line-suffix reveal, got ${JSON.stringify(markdownLine)}`
    );
    assert(markdownLine.line === 12, `expected line metadata 12, got ${JSON.stringify(markdownLine)}`);
    assert(
      new URL(markdownLine.target, "http://routec.test").searchParams.get("path") === `${realpathSync(notesPath)}:12`,
      `expected target path to retain :12, got ${markdownLine.target}`
    );

    const plainLine = annotationFor(annotations, `${notesPath}:3`);
    assertFilePreviewAnnotation(plainLine, `${notesPath}:3`, notesPath);
    assert(
      plainLine.display_text === "notes.md:3" &&
        plainLine.path_display_text === "docs/notes.md:3" &&
        plainLine.path_display_kind === "agent_relative",
      `expected plain absolute-in-agent display to collapse to basename and reveal relative path, got ${JSON.stringify(plainLine)}`
    );
    assert(
      new URL(plainLine.target, "http://routec.test").searchParams.get("path") === `${realpathSync(notesPath)}:3`,
      `expected plain target path to retain :3, got ${plainLine.target}`
    );

    const outsideLine = annotationFor(annotations, `[Outside](${outsidePath}:7)`);
    assertFilePreviewAnnotation(outsideLine, `[Outside](${outsidePath}:7)`, outsidePath);
    assert(
      outsideLine.display_text === "Outside" &&
        outsideLine.path_display_text === `${realpathSync(outsidePath)}:7` &&
        outsideLine.path_display_kind === "markdown_label_preserved",
      `expected outside-root display to preserve label and reveal absolute path, got ${JSON.stringify(outsideLine)}`
    );

    const previewLine = annotationFor(annotations, `[Preview](${existingPreviewTarget})`);
    assertFilePreviewAnnotation(previewLine, `[Preview](${existingPreviewTarget})`, notesPath);
    assert(
      previewLine.display_text === "Preview" &&
        previewLine.path_display_text === "docs/notes.md:9" &&
        previewLine.path_display_kind === "markdown_label_preserved" &&
        new URL(previewLine.target, "http://routec.test").searchParams.get("path") ===
          `${realpathSync(notesPath)}:9`,
      `expected app file-preview markdown target to preserve line suffix, got ${JSON.stringify(previewLine)}`
    );
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test("P98 buildLinkAnnotations emits no-link unsupported annotations for invalid local markdown targets", () => {
  const tempRoot = mkdtempSync(join(tmpdir(), "oysterun-link-p98-invalid-"));
  try {
    const agentRoot = join(tempRoot, "agent");
    mkdirSync(join(agentRoot, "docs"), { recursive: true });
    const validPath = join(agentRoot, "docs", "notes.md");
    writeFileSync(validPath, "# Notes\n");
    const missingAbsolute = join(agentRoot, "missing", "report.md");
    const missingLineAbsolute = `${missingAbsolute}:12`;

    const annotations = buildLinkAnnotations({
      text: [
        `[Missing Absolute](${missingAbsolute})`,
        `[Missing Line](${missingLineAbsolute})`,
        "[Missing Relative](docs/missing.md)",
        "[Valid](docs/notes.md)",
        "Plain docs/plain-missing.md",
        "[External](https://example.com/docs)",
        "[Site](/sites/agent-links/report.html)",
      ].join("\n"),
      agentId: "agent-links",
      agentRoot,
    });

    assertUnsupportedLocalPathAnnotation(
      annotationFor(annotations, `[Missing Absolute](${missingAbsolute})`),
      `[Missing Absolute](${missingAbsolute})`,
      missingAbsolute
    );
    assertUnsupportedLocalPathAnnotation(
      annotationFor(annotations, `[Missing Line](${missingLineAbsolute})`),
      `[Missing Line](${missingLineAbsolute})`,
      missingLineAbsolute
    );
    assertUnsupportedLocalPathAnnotation(
      annotationFor(annotations, "[Missing Relative](docs/missing.md)"),
      "[Missing Relative](docs/missing.md)",
      "docs/missing.md"
    );
    assertFilePreviewAnnotation(
      annotationFor(annotations, "[Valid](docs/notes.md)"),
      "[Valid](docs/notes.md)",
      validPath
    );
    assert(
      !annotationFor(annotations, "docs/plain-missing.md"),
      `plain missing paths must remain plain text without fresh clickable annotations, got ${JSON.stringify(annotations)}`
    );
    assert(
      !annotationFor(annotations, "[External](https://example.com/docs)"),
      "external markdown href should remain baseline markdown"
    );
    assert(
      !annotationFor(annotations, "[Site](/sites/agent-links/report.html)"),
      "unresolved /sites markdown href should keep normal site behavior without local fail-closed classification"
    );
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test("buildLinkAnnotations preserves inline code, fenced code, markdown text spans, and attached file exclusions", () => {
  const tempAgentFolder = mkdtempSync(join(tmpdir(), "oysterun-link-annotations-"));
  try {
    mkdirSync(join(tempAgentFolder, "docs"), { recursive: true });
    writeFileSync(join(tempAgentFolder, "docs", "notes.md"), "# Notes\n");

    const annotations = buildLinkAnnotations({
      text: [
        "[Attached files]",
        "docs/notes.md",
        "",
        "Inline `docs/notes.md`",
        "```",
        "docs/notes.md",
        "```",
        "Bare root / should remain plain text",
        "[root](/)",
        "[notes](docs/notes.md)",
        "Plain docs/notes.md",
      ].join("\n"),
      agentId: "agent-links",
      agentRoot: tempAgentFolder,
    });

    assert(annotations.length === 3, `expected markdown root, markdown local, and plain annotations only, got ${JSON.stringify(annotations)}`);
    assert(
      annotations.some((entry) => entry.source === "markdown_link" && entry.raw_text === "[root](/)"),
      `expected explicit markdown root link annotation, got ${JSON.stringify(annotations)}`
    );
    assert(
      annotations.some((entry) => entry.source === "markdown_link" && entry.raw_text === "[notes](docs/notes.md)"),
      `expected markdown local link annotation, got ${JSON.stringify(annotations)}`
    );
    assert(
      annotations.some((entry) => entry.source === "plain_path" && entry.raw_text === "docs/notes.md"),
      `expected one plain path annotation outside exclusions, got ${JSON.stringify(annotations)}`
    );
    assert(
      !annotations.some((entry) => entry.source === "plain_path" && entry.raw_text === "/"),
      `bare root slash must not be promoted as a plain path annotation, got ${JSON.stringify(annotations)}`
    );
  } finally {
    rmSync(tempAgentFolder, { recursive: true, force: true });
  }
});

test("Route C link annotation policy excludes tool rows and long bodies while preserving prose annotations", () => {
  const tempAgentFolder = mkdtempSync(join(tmpdir(), "oysterun-routec-link-policy-"));
  const outsideRoot = mkdtempSync(join(tmpdir(), "oysterun-routec-link-policy-outside-"));
  try {
    mkdirSync(join(tempAgentFolder, "docs"), { recursive: true });
    mkdirSync(join(tempAgentFolder, "docs", "reports"), { recursive: true });
    mkdirSync(join(tempAgentFolder, ".oysterun", "site", "reports"), { recursive: true });
    mkdirSync(join(outsideRoot, "reports"), { recursive: true });
    writeFileSync(join(tempAgentFolder, "docs", "notes.md"), "# Notes\n");
    writeFileSync(join(tempAgentFolder, "docs", "reports", "README.md"), "# Reports\n");
    const outsideFile = join(outsideRoot, "reports", "host-wide.md");
    writeFileSync(outsideFile, "# Host-wide\n");
    writeFileSync(join(tempAgentFolder, ".oysterun", "config.json"), JSON.stringify({
      web: {
        root: ".oysterun/site",
        access: "owner_only",
      },
    }));
    writeFileSync(
      join(tempAgentFolder, ".oysterun", "site", "reports", "alpha.html"),
      "<!doctype html><html><body>alpha</body></html>\n"
    );
    const shortBody = [
      "See docs/notes.md",
      "Open docs/reports/",
      `Outside Host file ${outsideFile}`,
      "Site /sites/agent-links/reports/alpha.html",
      "External https://example.com/demo",
    ].join("\n");
    const shortContent = { msgtype: "m.text", body: shortBody };

    assert(
      shouldAnnotateRouteCProviderSemanticMarkdownLinks({
        semanticType: "message.assistant",
        body: shortBody,
      }) === true,
      "assistant prose should remain eligible for provider link annotations"
    );
    assert(
      shouldAnnotateRouteCProviderSemanticMarkdownLinks({
        semanticType: "thinking.reasoning",
        body: shortBody,
      }) === true,
      "visible thinking prose should remain eligible for provider link annotations"
    );
    assert(
      shouldAnnotateRouteCProviderSemanticMarkdownLinks({
        semanticType: "tool.result",
        body: shortBody,
      }) === false,
      "tool.result must not receive provider markdown link annotations"
    );
    assert(
      shouldAnnotateRouteCProviderSemanticMarkdownLinks({
        semanticType: "tool.failure",
        body: shortBody,
      }) === false,
      "tool.failure must not receive provider markdown link annotations"
    );

    const assistantContent = attachRouteCProviderSemanticMarkdownLinkAnnotationsForContent({
      content: shortContent,
      semanticType: "message.assistant",
      body: shortBody,
      agentId: "agent-links",
      agentRoot: tempAgentFolder,
    });
    assert(
      Array.isArray(assistantContent.link_annotations) &&
        assistantContent.link_annotations.length === 5,
      `assistant prose should receive agent file, directory, host-scoped file, site, and external annotations, got ${JSON.stringify(assistantContent)}`
    );
    assert(
      assistantContent.link_annotations.some(
        (entry) =>
          entry.kind === "directory_link" &&
          entry.raw_text === "docs/reports/"
      ),
      `assistant prose should preserve directory annotations, got ${JSON.stringify(assistantContent)}`
    );
    assert(
      assistantContent.link_annotations.some(
        (entry) =>
          entry.kind === "file_preview_link" &&
          entry.raw_text === outsideFile &&
          entry.path_display_text === realpathSync(outsideFile)
      ),
      `assistant prose should preserve host-scoped outside-root file annotations, got ${JSON.stringify(assistantContent)}`
    );
    assert(
      assistantContent.link_annotations.some(
        (entry) =>
          entry.kind === "browser_link" &&
          entry.target === "/sites/agent-links/reports/alpha.html"
      ),
      `assistant prose should preserve Host-classified /sites browser links, got ${JSON.stringify(assistantContent)}`
    );
    assert(
      assistantContent.link_annotations.some(
        (entry) =>
          entry.kind === "external_url" &&
          entry.target === "https://example.com/demo"
      ),
      `assistant prose should preserve external_url annotations without internal routing, got ${JSON.stringify(assistantContent)}`
    );

    const toolContent = attachRouteCProviderSemanticMarkdownLinkAnnotationsForContent({
      content: shortContent,
      semanticType: "tool.result",
      body: shortBody,
      agentId: "agent-links",
      agentRoot: tempAgentFolder,
    });
    assert(
      !Array.isArray(toolContent.link_annotations),
      `tool rows must ignore annotations, got ${JSON.stringify(toolContent)}`
    );

    const longBody = `${"x".repeat(20001)} docs/notes.md`;
    assert(
      shouldAnnotateRouteCProviderSemanticMarkdownLinks({
        semanticType: "message.assistant",
        body: longBody,
      }) === false,
      "provider annotations must fail closed for bodies over 20000 chars"
    );
    assert(
      buildRouteCMatrixContentAssetLinkAnnotations({
        content: { msgtype: "m.text", body: longBody },
        agentRoot: tempAgentFolder,
      }).length === 0,
      "user/chat Matrix content annotations must fail closed for bodies over 20000 chars"
    );
    const chatContentAnnotations = buildRouteCMatrixContentAssetLinkAnnotations({
      content: shortContent,
      agentId: "agent-links",
      agentRoot: tempAgentFolder,
      workspacePolicy: { readablePaths: [] },
      assetReadablePaths: [],
    });
    assert(
      chatContentAnnotations.length === 4 &&
        chatContentAnnotations.some(
          (entry) => entry.kind === "file_preview_link" && entry.raw_text === "docs/notes.md"
        ) &&
        chatContentAnnotations.some(
          (entry) => entry.kind === "directory_link" && entry.raw_text === "docs/reports/"
        ) &&
        chatContentAnnotations.some(
          (entry) => entry.kind === "file_preview_link" && entry.raw_text === outsideFile
        ) &&
        chatContentAnnotations.some(
          (entry) =>
            entry.kind === "browser_link" &&
            entry.target === "/sites/agent-links/reports/alpha.html"
        ) &&
        !chatContentAnnotations.some((entry) => entry.kind === "external_url"),
      `user/chat Matrix content annotations must cover Host file, directory, and /sites links while leaving external URLs to the renderer policy, got ${JSON.stringify(chatContentAnnotations)}`
    );

    const annotatedUserSemanticContent = attachRouteCMatrixContentAssetLinkAnnotations({
      content: {
        msgtype: "m.text",
        body: shortBody,
        "org.oysterun.semantic.v1": {
          semantic_type: "message.user",
        },
      },
      agentId: "agent-links",
      agentRoot: tempAgentFolder,
    });
    assert(
      annotatedUserSemanticContent.body === shortBody,
      "message.user annotation attachment must preserve stored Matrix body identity"
    );
    assert(
      annotatedUserSemanticContent.link_annotations?.length === 4 &&
        annotatedUserSemanticContent.link_annotations.some(
          (entry) =>
            entry.kind === "browser_link" &&
            entry.raw_text === "/sites/agent-links/reports/alpha.html"
        ),
      `message.user semantic content must receive current-session local/site annotations, got ${JSON.stringify(annotatedUserSemanticContent)}`
    );

    const invalidLocalMarkdownBody = "[Missing](docs/missing.md)";
    const invalidAssistantContent = attachRouteCProviderSemanticMarkdownLinkAnnotationsForContent({
      content: { msgtype: "m.text", body: invalidLocalMarkdownBody },
      semanticType: "message.assistant",
      body: invalidLocalMarkdownBody,
      agentId: "agent-links",
      agentRoot: tempAgentFolder,
    });
    assert(
      invalidAssistantContent.link_annotations?.length === 1 &&
        invalidAssistantContent.link_annotations[0].kind === "unsupported_local_path" &&
        invalidAssistantContent.link_annotations[0].display_text === "docs/missing.md",
      `assistant invalid local markdown must carry unsupported no-link annotation, got ${JSON.stringify(invalidAssistantContent)}`
    );

    const invalidChatAnnotations = buildRouteCMatrixContentAssetLinkAnnotations({
      content: { msgtype: "m.text", body: invalidLocalMarkdownBody },
      agentId: "agent-links",
      agentRoot: tempAgentFolder,
    });
    assert(
      invalidChatAnnotations.length === 1 &&
        invalidChatAnnotations[0].kind === "unsupported_local_path" &&
        invalidChatAnnotations[0].display_text === "docs/missing.md",
      `user/chat invalid local markdown must carry unsupported no-link annotation, got ${JSON.stringify(invalidChatAnnotations)}`
    );
  } finally {
    rmSync(tempAgentFolder, { recursive: true, force: true });
    rmSync(outsideRoot, { recursive: true, force: true });
  }
});

test("Route C Matrix media captions receive Host-owned link annotations from durable metadata", () => {
  const tempAgentFolder = mkdtempSync(join(tmpdir(), "oysterun-routec-media-links-"));
  const outsideRoot = mkdtempSync(join(tmpdir(), "oysterun-routec-media-links-outside-"));
  const mediaNamespace = "org.oysterun.media.v1";
  try {
    mkdirSync(join(tempAgentFolder, "docs"), { recursive: true });
    mkdirSync(join(tempAgentFolder, "docs", "reports"), { recursive: true });
    mkdirSync(join(outsideRoot, "media"), { recursive: true });
    const localFile = join(tempAgentFolder, "docs", "caption.md");
    const localDirectory = join(tempAgentFolder, "docs", "reports");
    const hostWideFile = join(outsideRoot, "media", "host-wide-caption.md");
    writeFileSync(localFile, "# Caption\n");
    writeFileSync(hostWideFile, "# Host wide\n");

    const imageCaption = `Review ${localDirectory} and ${hostWideFile}`;
    const imageContent = {
      msgtype: "m.image",
      body: imageCaption,
      filename: "caption-proof.png",
      [mediaNamespace]: {
        provider_prompt_user_message: imageCaption,
        split_text_event_created: false,
      },
    };
    const imageAnnotations = buildRouteCMatrixContentAssetLinkAnnotations({
      content: imageContent,
      agentId: "media-agent",
      agentRoot: tempAgentFolder,
      workspacePolicy: { readablePaths: [] },
      assetReadablePaths: [],
    });
    assertDirectoryAnnotation(
      annotationFor(imageAnnotations, localDirectory),
      localDirectory,
      localDirectory
    );
    assertFilePreviewAnnotation(
      annotationFor(imageAnnotations, hostWideFile),
      hostWideFile,
      hostWideFile
    );

    for (const msgtype of ["m.file", "m.video", "m.audio"]) {
      const caption = `Open ${localFile}`;
      const mediaContent = {
        msgtype,
        body: caption,
        filename: `${msgtype.slice(2)}-caption-proof.dat`,
        [mediaNamespace]: {
          provider_prompt_user_message: caption,
          split_text_event_created: false,
        },
      };
      const annotations = buildRouteCMatrixContentAssetLinkAnnotations({
        content: mediaContent,
        agentId: "media-agent",
        agentRoot: tempAgentFolder,
      });
      assertFilePreviewAnnotation(
        annotationFor(annotations, localFile),
        localFile,
        localFile
      );
    }

    const absoluteWithoutLiveAgentRoot = buildRouteCMatrixContentAssetLinkAnnotations({
      content: {
        msgtype: "m.image",
        body: `Open ${hostWideFile}`,
        filename: "absolute-proof.png",
        [mediaNamespace]: {
          provider_prompt_user_message: `Open ${hostWideFile}`,
          split_text_event_created: false,
        },
      },
      agentId: "media-agent",
      agentRoot: "",
    });
    assertFilePreviewAnnotation(
      annotationFor(absoluteWithoutLiveAgentRoot, hostWideFile),
      hostWideFile,
      hostWideFile
    );

    const relativeWithoutAgentRoot = buildRouteCMatrixContentAssetLinkAnnotations({
      content: {
        msgtype: "m.image",
        body: "Open docs/caption.md",
        filename: "relative-proof.png",
        [mediaNamespace]: {
          provider_prompt_user_message: "Open docs/caption.md",
          split_text_event_created: false,
        },
      },
      agentId: "media-agent",
      agentRoot: "",
    });
    assert(
      relativeWithoutAgentRoot.length === 0,
      `relative media captions without agentRoot must fail closed, got ${JSON.stringify(relativeWithoutAgentRoot)}`
    );

    const filenameOnlyFallback = buildRouteCMatrixContentAssetLinkAnnotations({
      content: {
        msgtype: "m.image",
        body: "caption-proof.png",
        filename: "caption-proof.png",
        [mediaNamespace]: {
          split_text_event_created: false,
        },
      },
      agentId: "media-agent",
      agentRoot: tempAgentFolder,
    });
    assert(
      filenameOnlyFallback.length === 0,
      `filename-only media fallback must not be annotated, got ${JSON.stringify(filenameOnlyFallback)}`
    );

    const mismatchedMetadata = buildRouteCMatrixContentAssetLinkAnnotations({
      content: {
        msgtype: "m.image",
        body: `Visible ${localFile}`,
        filename: "mismatch-proof.png",
        [mediaNamespace]: {
          provider_prompt_user_message: `Different ${localFile}`,
          split_text_event_created: false,
        },
      },
      agentId: "media-agent",
      agentRoot: tempAgentFolder,
    });
    assert(
      mismatchedMetadata.length === 0,
      `media annotation source must match the visible body, got ${JSON.stringify(mismatchedMetadata)}`
    );

    const annotatedContent = attachRouteCMatrixContentAssetLinkAnnotations({
      content: imageContent,
      agentId: "media-agent",
      agentRoot: tempAgentFolder,
      workspacePolicy: { allowedPaths: [] },
      assetReadablePaths: [],
    });
    assert(
      annotatedContent !== imageContent &&
        annotatedContent.msgtype === "m.image" &&
        annotatedContent.body === imageCaption &&
        annotatedContent[mediaNamespace] === imageContent[mediaNamespace] &&
        annotatedContent[mediaNamespace].split_text_event_created === false,
      `media annotation attachment must preserve Matrix body/msgtype/metadata identity, got ${JSON.stringify(annotatedContent)}`
    );
    assert(
      annotatedContent.link_annotations?.length === 2,
      `expected two media caption annotations, got ${JSON.stringify(annotatedContent.link_annotations)}`
    );
  } finally {
    rmSync(tempAgentFolder, { recursive: true, force: true });
    rmSync(outsideRoot, { recursive: true, force: true });
  }
});

test("Route C P160 multi-media captions receive Host-owned link annotations from custom metadata", () => {
  const tempAgentFolder = mkdtempSync(join(tmpdir(), "oysterun-routec-p160-media-links-"));
  const mediaNamespace = "org.oysterun.media.v1";
  try {
    mkdirSync(join(tempAgentFolder, "docs"), { recursive: true });
    const localFile = join(tempAgentFolder, "docs", "grouped-caption.md");
    writeFileSync(localFile, "# Grouped caption\n");

    const caption = `Open ${localFile}`;
    const multiMediaContent = {
      msgtype: "org.oysterun.multi_media",
      body: caption,
      [mediaNamespace]: {
        contract: "routec_multi_media_product_message_v1",
        caption: {
          body: caption,
          formatted_body: null,
          link_annotations: [],
        },
        attachments: [
          {
            index: 0,
            content_uri: "mxc://oysterun.local/p160-a",
            filename: "a.png",
            mimetype: "image/png",
            byte_size: 10,
            info: { mimetype: "image/png", size: 10 },
          },
          {
            index: 1,
            content_uri: "mxc://oysterun.local/p160-b",
            filename: "b.png",
            mimetype: "image/png",
            byte_size: 11,
            info: { mimetype: "image/png", size: 11 },
          },
        ],
      },
    };

    const annotatedContent = attachRouteCMatrixContentAssetLinkAnnotations({
      content: multiMediaContent,
      agentId: "media-agent",
      agentRoot: tempAgentFolder,
    });
    assert(
      annotatedContent !== multiMediaContent &&
        annotatedContent.msgtype === "org.oysterun.multi_media" &&
        annotatedContent.body === caption &&
        annotatedContent[mediaNamespace] === multiMediaContent[mediaNamespace],
      `P160 multi-media annotation attachment must preserve Matrix body/msgtype/metadata identity, got ${JSON.stringify(annotatedContent)}`
    );
    assertFilePreviewAnnotation(
      annotationFor(annotatedContent.link_annotations, localFile),
      localFile,
      localFile
    );

    const emptyCaptionAnnotations = buildRouteCMatrixContentAssetLinkAnnotations({
      content: {
        msgtype: "org.oysterun.multi_media",
        body: "2 attached files",
        [mediaNamespace]: {
          contract: "routec_multi_media_product_message_v1",
          caption: {
            body: "",
            formatted_body: null,
            link_annotations: [],
          },
          attachments: multiMediaContent[mediaNamespace].attachments,
        },
      },
      agentId: "media-agent",
      agentRoot: tempAgentFolder,
    });
    assert(
      emptyCaptionAnnotations.length === 0,
      `P160 grouped media fallback body must not be annotated as a caption, got ${JSON.stringify(emptyCaptionAnnotations)}`
    );
  } finally {
    rmSync(tempAgentFolder, { recursive: true, force: true });
  }
});

console.log(`\n  ${passed} passed, ${failed} failed\n`);
if (failed > 0) process.exit(1);
