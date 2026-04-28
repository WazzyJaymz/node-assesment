'use strict';

/**
 * Calculation controller. Inputs are pre-validated by Zod middleware:
 *   - `req.params.id` is already a positive integer
 *   - `req.body` for create is already `{ name: string, expression: string }`
 *     with bounded lengths
 */

function createCalculationController({ calculationService }) {
  if (!calculationService) throw new TypeError('createCalculationController: calculationService is required');

  async function getOne(req, res) {
    const calculation = await calculationService.getById(req.auth.accountId, req.params.id);
    res.json(calculation);
  }

  async function create(req, res) {
    const { name, expression } = req.body;
    const created = await calculationService.createCalculation(req.auth.accountId, { name, expression });
    res.status(201).json(created);
  }

  async function evaluate(req, res) {
    const evaluated = await calculationService.evaluateById(req.auth.accountId, req.params.id);
    res.json(evaluated);
  }

  return { getOne, create, evaluate };
}

module.exports = { createCalculationController };
