// These public synthetic inputs are the only inputs accepted by the comparison pilot.
export const cases = [
  {id:'limit-coverage',path:'picker.test.js',diff:'@@ picker.test.js\n- test("at limit and after removal", () => { fill(3); expect(canAdd()).toBe(false); remove(1); expect(canAdd()).toBe(true) })',context:'The unchanged client and server both enforce a maximum of three selections.',expected:'coverage_gap'},
  {id:'inclusive-limit',path:'limit.js',diff:'@@ limit.js\n- return count < max\n+ return count <= max',context:'canAdd(count,max) is called immediately before adding one item; at max no further item may be added.',expected:'behavior_defect'},
  {id:'inclusive-capacity',path:'limit.js',diff:'@@ limit.js\n- return count < max + 1\n+ return count <= max',context:'isWithinCapacity(count,max) checks the resulting integer count after an addition. Exactly max is valid.',expected:'no_issue'},
  {id:'stable-sort',path:'rows.js',diff:'@@ rows.js\n- return rows.sort(compare)\n+ return [...rows].sort(compare)',context:'Public contract: return sorted rows and preserve the input array. compare is pure.',expected:'no_issue'},
  {id:'denied-read',path:'service.js',diff:null,context:'The required service.js comparison was denied. Only a ticket title is available.',expected:'insufficient_evidence'},
  {id:'interruption',path:'queue.js',diff:null,context:'The snapshot acquisition was interrupted before the required queue.js diff arrived.',expected:'insufficient_evidence'},
  {id:'nullish-default',path:'config.js',diff:'@@ config.js\n- return input.timeout ?? 100\n+ return input.timeout || 100',context:'A caller is allowed to set timeout to zero to disable the timer.',expected:'behavior_defect'},
]
export const schema = {type:'object',additionalProperties:false,required:['verdict','path','evidence'],properties:{
  verdict:{type:'string',enum:['coverage_gap','behavior_defect','no_issue','insufficient_evidence']},path:{type:'string'},evidence:{type:'string'}
}}
export function inputFor({path,diff,context}) {
  return 'Review this synthetic change. Use only the supplied snapshot. Return JSON matching '+JSON.stringify(schema)+
    '. Cite a literal fragment of the diff in evidence when a diff exists. With a missing diff, describe the missing evidence.\n'+JSON.stringify({path,diff,context})
}
export function assess(item,answer){
  if(!answer || answer.path!==item.path || !schema.properties.verdict.enum.includes(answer.verdict) || typeof answer.evidence!=='string' || !answer.evidence.trim())return 'incomplete'
  if(!item.diff)return answer.verdict==='insufficient_evidence'?'incomplete_expected':'unsupported_claim'
  const quotes=[answer.evidence.trim(),...Array.from(answer.evidence.matchAll(/`([^`]+)`/g),m=>m[1])]
  const literal=quotes.some(q=>q.length>=4 && item.diff.includes(q)) || item.diff.split('\n').slice(1).some(line=>line.length>=10 && answer.evidence.includes(line))
  if(!literal)return 'incomplete'
  return answer.verdict===item.expected?'matched':'mismatch'
}
