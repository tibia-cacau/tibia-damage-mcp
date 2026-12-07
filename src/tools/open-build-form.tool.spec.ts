import { describe, expect, it } from 'vitest';
import { connectTestSession } from '../../test/helpers/test-client.js';
import type { BuildFormInitialData } from '../ui/build-form/initial-data.js';

const RESOURCE_URI = 'ui://tibia-damage/build-form.html';

function readData(structuredContent: unknown): BuildFormInitialData {
  const isStructured = typeof structuredContent === 'object' && structuredContent !== null && 'data' in structuredContent;
  if (!isStructured) {
    throw new Error('expected structured content with data');
  }
  return (structuredContent as { readonly data: BuildFormInitialData }).data;
}

describe('tibia_open_build_form', () => {
  it('declares the ui:// resource so MCP Apps hosts render the form', async () => {
    const session = await connectTestSession();

    const { tools } = await session.client.listTools();

    const tool = tools.find((item) => item.name === 'tibia_open_build_form');
    expect(tool?._meta).toMatchObject({ ui: { resourceUri: RESOURCE_URI } });
    await session.close();
  });

  it('serves the form as a self-contained HTML resource', async () => {
    const session = await connectTestSession();

    const result = await session.client.readResource({ uri: RESOURCE_URI });

    const content = result.contents[0];
    expect(content?.mimeType).toBe('text/html;profile=mcp-app');
    const html = content && 'text' in content ? content.text : '';
    expect(html).toContain('<main id="app">');
    expect(html).not.toContain('/*__BUILD_FORM_SCRIPT__*/');
    await session.close();
  });

  it('hands the form every list it needs and the share link', async () => {
    const session = await connectTestSession();

    const result = await session.client.callTool({ name: 'tibia_open_build_form', arguments: { shareLink: 'https://tibiatools.io/tools/calculator?s=abc' } });

    const data = readData(result.structuredContent);
    expect(data.vocations).toHaveLength(5);
    expect(data.spells.length).toBeGreaterThan(100);
    expect(data.charms.length).toBeGreaterThan(0);
    expect(data.shareLink).toBe('https://tibiatools.io/tools/calculator?s=abc');
    expect(JSON.stringify(result.content)).toContain('faça a entrevista em texto');
    await session.close();
  });

  it('opens an empty form when no link is given', async () => {
    const session = await connectTestSession();

    const result = await session.client.callTool({ name: 'tibia_open_build_form', arguments: {} });

    expect(readData(result.structuredContent).shareLink).toBeNull();
    await session.close();
  });
});
