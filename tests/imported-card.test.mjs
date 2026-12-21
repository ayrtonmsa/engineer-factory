import test from 'node:test'
import assert from 'node:assert/strict'
import { importedCard } from '../src/imported-card.mjs'

test('card identity uses Jira, Linear and other unambiguous issue links without guessing from titles',()=>{
  assert.deepEqual(importedCard({provider:'jira',key:'DEMO2-9999',title:'Jira title',url:'https://example.atlassian.net/browse/DEMO2-9999'}),{key:'DEMO2-9999',title:'Jira title',url:'https://example.atlassian.net/browse/DEMO2-9999'})
  assert.equal(importedCard({url:'https://linear.app/team/issue/TEST-999/slug',result:{structuredContent:{data:{identifier:'TEST-999',title:'Linear title'}}}}).title,'Linear title')
  assert.equal(importedCard({url:'https://example.com/tasks/TEST-9999',title:'Generic card'}).key,'TEST-9999')
  assert.equal(importedCard({url:'https://example.com/task/123',title:'Mentions TEST-999'}),null)
  assert.equal(importedCard({url:'https://example.com/TEST-1/TEST-2'}),null)
  assert.equal(importedCard({url:'https://example.com/TEST-1',kind:'pull'}),null)
  assert.equal(importedCard({key:'../unsafe',url:'https://example.com/TEST-1'}),null)
})
