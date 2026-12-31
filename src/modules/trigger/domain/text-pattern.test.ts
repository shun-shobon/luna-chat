import { describe, expect, it } from "vitest";

import { includesText, matchesTextPattern } from "./text-pattern";

describe("matchesTextPattern", () => {
	it.each([
		["binary_sensor.front_door", "binary_sensor.front_door", true],
		["binary_sensor.front_door", "binary_sensor.front_door_2", false],
		["climate.*", "climate.living", true],
		["climate.*", "sensor.climate_living", false],
		["*_battery", "sensor.phone_battery", true],
		["*_battery", "sensor.phone_battery_level", false],
		["sensor.*_temperature", "sensor.kitchen_temperature", true],
		["*", "light.kitchen", true],
		["*kitchen*", "light.kitchen_main", true],
		["light.kitchen", "lightXkitchen", false],
		["sensor.a+b", "sensor.a+b", true],
		["sensor.a+b", "sensor.aab", false],
		["sensor.(x)", "sensor.(x)", true],
	])("パターン %s と %s の一致は %s", (pattern, text, expected) => {
		expect(matchesTextPattern(pattern, text)).toBe(expected);
	});
});

describe("includesText", () => {
	it.each([
		["福岡の旅行", "旅行", true],
		["ＡＩの本", "ai", true],
		["ｵｷﾀ", "オキタ", true],
		["散歩", "旅行", false],
	])("%s が %s を含むかは %s", (text, part, expected) => {
		expect(includesText(text, part)).toBe(expected);
	});
});
