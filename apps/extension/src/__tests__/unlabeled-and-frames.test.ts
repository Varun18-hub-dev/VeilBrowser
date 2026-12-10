/**
 * @jest-environment jsdom
 */
import { SensitiveElementType, type SanitizedElement, type UnifiedSanitizedContext } from '@veilbrowse/shared-types';
import { getIconLabel, scanElement } from '../content/scanner';
import { validateAction } from '../content/action-validator';
import { buildVisualRequest } from '../content/visual';

function context(elements: SanitizedElement[]): UnifiedSanitizedContext {
  return {
    pageUrl: 'https://example.com/',
    pageTitle: 'Example',
    timestamp: 0,
    elements,
    visualRegions: [],
    isFailClosed: false,
    summary: { totalElements: elements.length, redactedCount: 0, blockedCount: 0, allowedCount: elements.length },
  } as unknown as UnifiedSanitizedContext;
}

function button(id: string, label: string | null): SanitizedElement {
  return {
    elementId: id,
    tagName: 'button',
    role: 'button',
    category: SensitiveElementType.NONE,
    decision: 'ALLOWED',
    accessibleLabel: label,
    interactable: true,
    bounds: { x: 0, y: 0, width: 30, height: 30 },
  } as SanitizedElement;
}

describe('icon-only controls', () => {
  it('labels icon buttons from title, alt text, SVG title or icon class', () => {
    document.body.innerHTML =
      '<button id="a" title="Remove item"><svg></svg></button>' +
      '<button id="b"><img src="x.png" alt="Delete address"></button>' +
      '<button id="c"><svg><title>Send message</title></svg></button>' +
      '<button id="d"><i class="fa fa-trash-can"></i></button>' +
      '<div id="e" role="button"><span class="material-symbols delete_forever"></span></div>' +
      '<button id="f"><span class="x9f2"></span></button>';
    const label = (id: string) => getIconLabel(document.getElementById(id) as HTMLElement);
    expect(label('a')).toBe('Remove item');
    expect(label('b')).toBe('Delete address');
    expect(label('c')).toBe('Send message');
    expect(label('d')).toBe('delete (icon)');
    expect(label('e')).toBe('delete (icon)');
    expect(label('f')).toBeNull();
  });

  it('gives a trash-icon button a label the scanner reports', () => {
    document.body.innerHTML = '<button id="t"><i class="icon icon-trash"></i></button>';
    const scanned = scanElement(document.getElementById('t') as HTMLElement);
    expect(scanned?.accessibleLabel).toBe('delete (icon)');
  });

  it('asks the user before clicking a delete icon', () => {
    const res = validateAction({ action: 'CLICK', targetId: 'del' }, context([button('del', 'delete (icon)')]));
    expect(res.decision).toBe('REQUIRES_CONFIRMATION');
  });

  it('asks the user before clicking a control with no label at all', () => {
    const res = validateAction({ action: 'CLICK', targetId: 'mystery' }, context([button('mystery', null)]));
    expect(res.decision).toBe('REQUIRES_CONFIRMATION');
    expect(res.reasons[0]).toContain('no label');
  });

  it('still approves an ordinary labelled button', () => {
    const res = validateAction({ action: 'CLICK', targetId: 'ok' }, context([button('ok', 'Show results')]));
    expect(res.decision).toBe('APPROVED');
  });
});

describe('embedded frames in screenshots', () => {
  it('blacks out every visible iframe, since its contents are not scanned', () => {
    document.body.innerHTML = '<iframe id="pay" src="about:blank"></iframe><iframe id="off" src="about:blank"></iframe>';
    const rect = (x: number, y: number, w: number, h: number) =>
      ({ left: x, top: y, width: w, height: h, right: x + w, bottom: y + h, x, y, toJSON: () => ({}) }) as DOMRect;
    (document.getElementById('pay') as HTMLElement).getBoundingClientRect = () => rect(10, 20, 300, 200);
    (document.getElementById('off') as HTMLElement).getBoundingClientRect = () => rect(10, 5000, 300, 200);
    const { payload } = buildVisualRequest(context([]), 'pay the bill', [], { x: 0, y: 0 }, { width: 1280, height: 720 });
    expect(payload.masks).toEqual([{ x: 10, y: 20, width: 300, height: 200 }]);
  });
});
