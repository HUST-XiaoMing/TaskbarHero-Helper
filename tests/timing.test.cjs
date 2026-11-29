'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const {wikiModel} = require('../wiki-model.cjs');

const stage = (key,hpEstimate,waves) => ({key,hpEstimate,waves});
const close = (actual,expected) => assert.ok(Math.abs(actual-expected) <= 1e-8 * expected,
  'Expected ' + expected + ', received ' + actual);

test('equal clear times with different HP support wave-dominated combat', () => {
  const predict = wikiModel([
    {stage:stage('a',100,10),seconds:100},
    {stage:stage('b',200,10),seconds:100}
  ]);
  assert.equal(typeof predict,'function');
  close(predict(stage('c',150,15)),150);
});

test('noisy decreasing times select a nonnegative wave-only fit', () => {
  const predict = wikiModel([
    {stage:stage('a',100,10),seconds:110},
    {stage:stage('b',200,10),seconds:90}
  ]);
  close(predict(stage('c',300,10)),100);
});

test('a negative wave coefficient selects the damage-only boundary', () => {
  const predict = wikiModel([
    {stage:stage('a',100,10),seconds:100},
    {stage:stage('b',200,10),seconds:300}
  ]);
  close(predict(stage('c',150,20)),210);
});

test('mixed damage and wave costs are invariant to HP unit changes', () => {
  for (const scale of [1e-12,1,1e12]) {
    const predict = wikiModel([
      {stage:stage('a',100*scale,10),seconds:40},
      {stage:stage('b',200*scale,15),seconds:70}
    ]);
    close(predict(stage('c',300*scale,20)),100);
  }
});

test('indistinguishable or invalid calibrations preserve the conservative fallback', () => {
  assert.equal(wikiModel([
    {stage:stage('a',100,10),seconds:50},
    {stage:stage('b',200,20),seconds:100}
  ]),null);
  assert.equal(wikiModel([
    {stage:stage('a',100,10),seconds:50},
    {stage:stage('a',200,20),seconds:100}
  ]),null);
});
