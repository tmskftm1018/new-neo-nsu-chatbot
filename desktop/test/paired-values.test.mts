import {test} from "node:test";
import assert from "node:assert/strict";
import {pairedValues} from "../src/paired-values.ts";
const make=(text,extra={})=>{
 const url="https://www.nsu.ac.kr/?m1=page&menu_id=356";
 return {url,title:"학사 안내",links:[],notices:[],passages:[{kind:"official",id:"",title:"학사 안내",url,text,...extra}]};
};
test("paired labels carry through their own units and the full qualifying sentence",()=>{
 const q="실습과 이론은 각각 몇 퍼센트야?";
 const sentence="평가 기준은 이론 45%, 실습 55%이며 과목에 따라 조정할 수 있다.";
 assert.equal(pairedValues(q,[make(sentence)])?.text,sentence);
 for(const text of ["실습과 이론은 40%, 60%다.","실습 50%, 출석 50%다.","이론 45%, 실습 55%로 변경됐다.","실습 50%와 이론 50%"]){
   assert.equal(pairedValues(q,[make(text)]),undefined);
 }
 assert.equal(pairedValues(q,[make(sentence),make("실습 25%, 이론 75%이다.")]),undefined);
 assert.equal(pairedValues(q,[make(sentence,{extraction:"ocr"})]),undefined);
 assert.equal(pairedValues(q,[make(sentence,{tableHeader:"학기"})]),undefined);
 assert.equal(pairedValues("전공과 교양은 각각 몇 학점이야?",[make("교양 28학점, 전공 78학점 이수한다.")])?.evidence.length,1);
});
