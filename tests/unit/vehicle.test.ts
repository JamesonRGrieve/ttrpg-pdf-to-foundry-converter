// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from "vitest";
import {
    isVehicleLabel,
    isVehicleProfile,
    panelPairs,
    parseVehicle,
    untransposed,
} from "../../src/infer/vehicle.ts";

const PROFILE = [
    "FRONT:12 SIDE: 9 REAR 7",
    "CRUISING SPEED: 60 KPH TACTICAL SPEED: 12 M",
    "MANOEUVRABILITY: -5 SIZE: ENORMOUS AVL: SC",
    "CARRYING CAPACITY: 4 INTEGRITY: 18 THREAT: 6",
    "CREW: DRIVER (FORE), SPOTTER",
    "VEHICLE TRAITS: ENCLOSED, TRACKED",
    "Mud Skirts: The hauler ignores difficult terrain.",
].join("\n");

describe("vehicle profiles", () => {
    it("reads each schema label's value to the next label on its line", () => {
        const pairs = panelPairs(PROFILE);
        expect(pairs.get("size")).toBe("ENORMOUS");
        expect(pairs.get("avl")).toBe("SC");
        expect(pairs.get("tactical speed")).toBe("12 M");
        expect(pairs.get("rear")).toBe("7");
        expect(pairs.get("vehicle traits")).toBe("ENCLOSED, TRACKED");
        expect(pairs.has("mud skirts")).toBe(false);
    });

    it("needs armour facings and integrity to be a vehicle", () => {
        expect(isVehicleProfile(panelPairs(PROFILE))).toBe(true);
        expect(isVehicleProfile(panelPairs("INTEGRITY: 18\nTHREAT: 6"))).toBe(false);
        expect(isVehicleProfile(panelPairs("The rear 16 metres of the hold."))).toBe(false);
    });

    it("maps the profile onto the land-craft schema", () => {
        const { kind, system, unparsed } = parseVehicle(panelPairs(PROFILE));
        expect(kind).toBe("terracraft");
        expect(unparsed).toEqual([]);
        expect(system).toEqual({
            armour: {
                front: { value: 12, descriptor: "" },
                side: { value: 9, descriptor: "" },
                rear: { value: 7, descriptor: "" },
            },
            speed: { cruising: 60, tactical: 12, notes: "" },
            manoeuverability: -5,
            integrity: { max: 18, value: 18, critical: 0 },
            threatLevel: 6,
            passengers: 4,
            size: 6,
            sizeDescriptor: "Enormous",
            availability: "scarce",
            crew: { required: 2, notes: "Driver (fore), spotter" },
            traitsText: "Enclosed, Tracked",
            locomotion: "tracked",
        });
    });

    it("reads a printed type the text layer ran into the next label", () => {
        const { kind, system } = parseVehicle(panelPairs("Type: SpacecraftTactical Speed: 18m"));
        expect(kind).toBe("aircraft");
        expect(system["vehicleClass"]).toBe("space");
    });

    it("reads a carrying capacity of None as zero", () => {
        const { unparsed } = parseVehicle(panelPairs("CARRYING CAPACITY: None."));
        expect(unparsed).toEqual([]);
    });

    it("makes a craft with the Flyer trait an aircraft", () => {
        const { kind, system } = parseVehicle(panelPairs("VEHICLE TRAITS: ENCLOSED, FLYER, SKIMMER"));
        expect(kind).toBe("aircraft");
        expect(system["vehicleClass"]).toBe("air");
        // A skimmer, by its traits or its printed type, is one the schema's aircraft model holds.
        const skimmer = parseVehicle(panelPairs("VEHICLE TRAITS: BIKE, SKIMMER"));
        expect(skimmer.kind).toBe("aircraft");
        expect(skimmer.system).toMatchObject({ type: "skimmer", vehicleClass: "air", locomotion: "skimmer" });
        const printed = parseVehicle(panelPairs("TYPE: SKIMMER"));
        expect(printed.kind).toBe("aircraft");
        expect(printed.system["type"]).toBe("skimmer");
        expect(printed.system["locomotion"]).toBe("skimmer");
    });

    it("recognises profile labels however the text layer cased or spaced them", () => {
        expect(isVehicleLabel("CruisingSPEED")).toBe(true);
        expect(isVehicleLabel("Crew")).toBe(true);
        expect(isVehicleLabel("Lantern Sight")).toBe(false);
    });

    it("reports a size off the scale instead of guessing", () => {
        const { system, unparsed } = parseVehicle(panelPairs("SIZE: VAST"));
        expect(system).not.toHaveProperty("size");
        expect(unparsed).toEqual(["size: VAST"]);
    });

    it("reads the printed type into the schema's type, class and drive; a spacecraft or flyer is an aircraft", () => {
        const of = (type: string, traits = "Enclosed") =>
            parseVehicle(
                panelPairs(
                    `Type: ${type}\nFront 10, Side 10, Rear 10\nIntegrity: 20\nVehicle Traits: ${traits}`,
                ),
            );
        expect(of("Walker").system).toMatchObject({
            type: "walker",
            vehicleClass: "walker",
            locomotion: "walker",
        });
        expect(of("Skimmer").system).toMatchObject({
            type: "skimmer",
            vehicleClass: "air",
            locomotion: "skimmer",
        });
        const craft = of("Spacecraft");
        expect(craft.kind).toBe("aircraft");
        expect(craft.system).toMatchObject({
            type: "flyer",
            vehicleClass: "space",
            locomotion: "flyer",
            traitsText: "Enclosed, Spacecraft",
        });
        // A type the traits already name is not listed twice.
        expect(of("Spacecraft", "Spacecraft").system["traitsText"]).toBe("Spacecraft");
        expect(of("Flyer").kind).toBe("aircraft");
        // A drive the vehicle traits name stands.
        expect(of("Ground Vehicle", "Tracked").system).toMatchObject({
            type: "vehicle",
            vehicleClass: "ground",
            locomotion: "tracked",
        });
    });
});

describe("untransposed", () => {
    it("mends a type word printed with two neighbouring letters swapped", () => {
        expect(untransposed("Sapcecraft")).toBe("spacecraft");
        expect(untransposed("Wlaker")).toBe("walker");
        expect(untransposed("Lamplighter")).toBe("Lamplighter");
        expect(untransposed("Tnak")).toBe("Tnak");
    });
});

describe("panelPairs", () => {
    it("closes a line with the number its text layer set in the next line's label", () => {
        const pairs = panelPairs("Armour: Front 35, Side 35, Rear\n30 Carrying Capacity: Lamps");
        expect(pairs.get("rear")).toBe("30");
        expect(pairs.get("carrying capacity")).toBe("Lamps");
    });

    it("reads a facing run into its value, and one value for all facings", () => {
        expect(panelPairs("Armour: Front 35, Side 35, Rear30 Carrying Capacity: Lamps").get("rear")).toBe(
            "30",
        );
        const all = panelPairs("Armour: All 25Carrying Capacity: Wicks");
        expect([all.get("front"), all.get("side"), all.get("rear")]).toEqual(["25", "25", "25"]);
    });
});
