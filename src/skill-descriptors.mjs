// Read only literal catalog data; never import or evaluate project code.
export function legacySkillDescriptors(source){
  const start=source.indexOf('const tools: SkillToolDefinition[] =')
  if(start<0)throw new Error('Unsupported project skill catalog declaration.')
  const input=source.slice(start+'const tools: SkillToolDefinition[] ='.length)
  let index=0
  const space=()=>{while(true){const match=input.slice(index).match(/^(?:\s+|\/\/[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/)/);if(!match)break;index+=match[0].length}}
  const string=()=>{const quote=input[index++];let value='';while(index<input.length){const char=input[index++];if(char===quote)return value;if(char==='\\'){const next=input[index++];if(!['n','r','t','\\',"'",'"'].includes(next))throw new Error('Unsupported catalog escape.');value+=({n:'\n',r:'\r',t:'\t'})[next]??next}else value+=char}throw new Error('Unterminated catalog string.')}
  const parse=()=>{space();const char=input[index];if(char==='"'||char==="'")return string();if(char==='['||char==='{'){index++;const array=char==='[',value=array?[]:{},end=array?']':'}';space();while(input[index]!==end){let key;if(!array){space();key=input[index]==='"'||input[index]==="'"?string():input.slice(index).match(/^[A-Za-z][A-Za-z0-9_]*/)?.[0];if(!key||['__proto__','constructor','prototype'].includes(key))throw new Error('Invalid catalog key.');if(input[index-1]!=="'"&&input[index-1]!=='"')index+=key.length;space();if(input[index++]!==':')throw new Error('Expected catalog colon.')}const item=parse();if(array)value.push(item);else value[key]=item;space();if(input[index]===end)break;if(input[index++]!==',')throw new Error('Only literal catalog values are supported.');space()}index++;return value}const atom=input.slice(index).match(/^(true|false|null|-?\d+(?:\.\d+)?)(?=[\s,}\]])/);if(!atom)throw new Error('Only literal catalog values are supported.');index+=atom[0].length;return JSON.parse(atom[0])}
  const result=parse();if(!Array.isArray(result))throw new Error('Expected a skill catalog array.');return result.map(({id,...entry})=>({name:id,...entry}))
}
