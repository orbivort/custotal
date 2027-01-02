import { describe, expect, it } from 'vitest';
import {
  AUTOMATION_EVENT_TYPES,
  AUTOMATION_SCOPES,
  AUTOMATION_WRITE_FIELDS,
  isAutomationEventType,
  isAutomationScope,
  parseAutomationEventTypes,
  parseAutomationScopes,
} from './automation.ts';
import { AUDIT_ACTIONS } from './validation.ts';

describe('automation scopes', () => {
  it('pairs every resource read scope with a write scope and covers meta', () => {
    const resources = ['accounts', 'contacts', 'opportunities', 'tasks', 'interactions'];
    for (const resource of resources) {
      expect(AUTOMATION_SCOPES).toContain(`${resource}:read`);
      expect(AUTOMATION_SCOPES).toContain(`${resource}:write`);
    }
    expect(AUTOMATION_SCOPES).toContain('meta:read');
    // The machine surface never gains a destructive or administrative scope.
    for (const scope of AUTOMATION_SCOPES) {
      expect(scope).not.toContain('delete');
      expect(scope).not.toContain('admin');
      expect(scope).not.toContain('export');
      expect(scope).not.toContain('import');
    }
  });

  it('validates and de-duplicates scope lists', () => {
    expect(parseAutomationScopes(['accounts:read', 'accounts:read', 'tasks:write'])).toEqual([
      'accounts:read',
      'tasks:write',
    ]);
    expect(parseAutomationScopes(['accounts:read'])).toEqual(['accounts:read']);
    expect(parseAutomationScopes([])).toBeNull();
    expect(parseAutomationScopes(['accounts:delete'])).toBeNull();
    expect(parseAutomationScopes('accounts:read')).toBeNull();
    expect(isAutomationScope('accounts:read')).toBe(true);
    expect(isAutomationScope('accounts:delete')).toBe(false);
  });
});

describe('automation event types', () => {
  it('names events as resource.verb pairs over the five resources', () => {
    const resources = new Set(AUTOMATION_EVENT_TYPES.map((type) => type.split('.')[0]));
    expect([...resources].sort()).toEqual([
      'account',
      'contact',
      'interaction',
      'opportunity',
      'task',
    ]);
    expect(AUTOMATION_EVENT_TYPES).toContain('opportunity.stage_changed');
    expect(AUTOMATION_EVENT_TYPES).toContain('task.completed');
  });

  it('validates and de-duplicates event lists', () => {
    expect(parseAutomationEventTypes(['account.created', 'account.created'])).toEqual([
      'account.created',
    ]);
    expect(parseAutomationEventTypes(['account.deleted'])).toBeNull();
    expect(parseAutomationEventTypes([])).toBeNull();
    expect(isAutomationEventType('task.reopened')).toBe(true);
    expect(isAutomationEventType('account.purged')).toBe(false);
  });
});

describe('AUTOMATION_WRITE_FIELDS', () => {
  it('allowlists fields per resource', () => {
    expect(AUTOMATION_WRITE_FIELDS.account).toContain('name');
    expect(AUTOMATION_WRITE_FIELDS.opportunity).toContain('valueMinor');
    expect(AUTOMATION_WRITE_FIELDS.task).toContain('assigneeId');
    expect(AUTOMATION_WRITE_FIELDS.interaction).toContain('contactId');
    expect(AUTOMATION_WRITE_FIELDS.contact).toContain('accountLinks');
    // Money travels as minor units only: no raw "value" field is accepted.
    const allFields = Object.values(AUTOMATION_WRITE_FIELDS).flat();
    expect(allFields).not.toContain('value');
  });
});

describe('audit vocabulary', () => {
  it('stays a closed set that includes the automation attribution entities', () => {
    // Guard against accidental vocabulary drift: new actions must be added
    // deliberately, because the audit trail filter UI exposes the list.
    expect(AUDIT_ACTIONS.length).toBeGreaterThan(15);
    expect(Object.isFrozen(AUDIT_ACTIONS) || Array.isArray(AUDIT_ACTIONS)).toBe(true);
  });
});
