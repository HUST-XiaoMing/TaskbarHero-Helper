'use strict';

const test=require('node:test'),assert=require('node:assert/strict');
const {sourceRows}=require('../codex-cli.cjs');
const item={key:'gear',name:'长剑',grade:'UNCOMMON',gradeLabel:'罕见',sourceIds:[]};
const data={items:[item,{key:'ore',name:'矿石'}],sources:{},stages:{1101:{label:'普通 1-1 · 牧场'}},
 boxes:{starter:{name:'新手装备箱'},nested:{name:'内层装备箱'}},heroNames:{101:'骑士',501:'DLC 英雄'},events:{}};
function rows(sources){
 return sourceRows({...item,sourceIds:Object.keys(sources)},{...data,sources});
}

test('class-selected first-clear reward retains its single box without asserting randomness',()=>{
 const [row]=rows({first:{stageKey:'1101',kind:'first-clear',random:true,
  conditions:[{kind:'first-clear-only'},{kind:'hero-condition',heroKey:101,rule:'SelectOneByClass'}],
  chain:[{kind:'drop',rule:'SelectOneByClass',weight:10000},{kind:'open-box',itemKey:'starter'},
   {kind:'drop',rule:'EachDropOneWeight',weight:10000}]}});
 assert.match(row.details,/仅首次通关/);assert.match(row.details,/按职业选择（骑士）/);
 assert.match(row.details,/开箱路径：新手装备箱/);
 assert.doesNotMatch(row.details,/DLC|随机|非必掉|必掉|保证/);
});

test('DLC branch is distinct from class selection and does not imply an active-party requirement',()=>{
 const [row]=rows({dlc:{kind:'independent-box',boxKey:'starter',random:true,
  conditions:[{kind:'hero-condition',heroKey:501,rule:'EachDropOneWeight_DLCVariant'}],
  chain:[{kind:'open-box',itemKey:'starter'},{kind:'item-group',groupKey:'g'}]}});
 assert.match(row.details,/DLC 条件分支/);assert.match(row.details,/不表示必须出战/);
 assert.match(row.details,/随机物品组/);assert.doesNotMatch(row.details,/按职业选择/);
});

test('synthesis source keeps tier, result level and quality so distinct requirements do not collapse',()=>{
 const source={kind:'synthesis',recipeType:'Gear',recipeTier:1,resultLevel:1,resultGrade:'UNCOMMON',
  conditions:[{kind:'synthesis-result-pool'}],chain:[{kind:'item-group',groupKey:'g'}],random:true};
 const result=rows({low:source,high:{...source,recipeTier:2,resultLevel:10}});
 assert.equal(result.length,2);
 assert.match(result[0].details,/配方类型：装备/);assert.match(result[0].details,/结果品质：罕见/);
 assert.ok(result.some(r=>/配方阶级：1/.test(r.details)&&/结果等级：Lv\.1\b/.test(r.details)));
 assert.ok(result.some(r=>/配方阶级：2/.test(r.details)&&/结果等级：Lv\.10\b/.test(r.details)));
 assert.ok(result.every(r=>/仍需满足投入条件/.test(r.details)));
});

test('named cube recipe preserves ingredients and the entire nested box path',()=>{
 const [row]=rows({cube:{kind:'cube-recipe',name:'装备兑换',recipeType:'Gear',recipeTier:3,materials:'ore_5',
  conditions:[{kind:'recipe',recipeKey:'r'}],
  chain:[{kind:'open-box',itemKey:'starter'},{kind:'open-box',itemKey:'nested'}]}});
 assert.equal(row.name,'装备兑换');assert.match(row.details,/方块配方/);
 assert.match(row.details,/配方材料：矿石 ×5/);assert.match(row.details,/配方阶级：3/);
 assert.match(row.details,/开箱路径：新手装备箱 → 内层装备箱/);
});

test('unknown hero rules and missing localized names retain explicit conditions',()=>{
 const [row]=rows({future:{kind:'crafting',recipeType:'FutureRecipe',resultGrade:'FUTURE',
  conditions:[{kind:'hero-condition',heroKey:999,rule:'FutureRule'}],chain:[]}});
 assert.match(row.details,/英雄 999；适用规则待核实/);
 assert.match(row.details,/配方类型：FutureRecipe/);assert.match(row.details,/结果品质：FUTURE/);
 assert.doesNotMatch(row.details,/DLC|按职业选择/);
});
