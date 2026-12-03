import * as THREE from 'three';
import { EntityWorld } from './EntityWorld';

function terrainHeight(x: number, z: number): number {
  const distCenter = Math.hypot(x, z);
  const clearingFactor = THREE.MathUtils.smoothstep(distCenter, 6, 22);
  const hills =
    Math.sin(x * 0.085) * Math.cos(z * 0.075) * 3.4 +
    Math.sin(x * 0.19 + 1.3) * Math.sin(z * 0.17) * 1.25;
  const lakeBasin = z > 12 ? -THREE.MathUtils.smoothstep(z, 12, 26) * 2.2 : 0;
  return hills * clearingFactor + lakeBasin;
}

/**
 * Populates an EntityWorld with a procedural Bright Falls / Cauldron Lake-inspired
 * atmospheric scene so DuMalEngine Studio opens into a rich interactive 3D world.
 */
export function buildDemoWorld(world: EntityWorld): void {
  // 1. Sculpted terrain mesh
  const terrainGeo = new THREE.PlaneGeometry(140, 140, 96, 96);
  terrainGeo.rotateX(-Math.PI / 2);
  const pos = terrainGeo.attributes.position;
  const colors = new Float32Array(pos.count * 3);
  const tmpColor = new THREE.Color();

  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const z = pos.getZ(i);
    const y = terrainHeight(x, z);
    pos.setY(i, y);

    if (y < -0.5) {
      tmpColor.set('#142029');
    } else if (y < 1.2) {
      tmpColor.set('#1f2f24');
    } else {
      tmpColor.set('#2c3a2d');
    }
    colors[i * 3] = tmpColor.r;
    colors[i * 3 + 1] = tmpColor.g;
    colors[i * 3 + 2] = tmpColor.b;
  }
  terrainGeo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  terrainGeo.computeVertexNormals();

  const terrainMesh = new THREE.Mesh(
    terrainGeo,
    new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.92,
      metalness: 0.04,
    })
  );
  terrainMesh.receiveShadow = true;
  world.createEntity('Terrain — Bright Falls Clearing', {
    object3D: terrainMesh,
    tags: new Set(['terrain', 'environment']),
  });

  // 2. Cauldron Lake water plane
  const waterGeo = new THREE.PlaneGeometry(140, 60);
  waterGeo.rotateX(-Math.PI / 2);
  const waterMesh = new THREE.Mesh(
    waterGeo,
    new THREE.MeshStandardMaterial({
      color: '#0c2033',
      roughness: 0.14,
      metalness: 0.72,
      transparent: true,
      opacity: 0.88,
    })
  );
  waterMesh.position.set(0, -0.75, 36);
  waterMesh.receiveShadow = true;
  world.createEntity('Water — Cauldron Lake', {
    object3D: waterMesh,
    transform: {
      position: new THREE.Vector3(0, -0.75, 36),
      rotation: new THREE.Euler(),
      scale: new THREE.Vector3(1, 1, 1),
    },
    tags: new Set(['water', 'environment']),
  });

  // 3. Wooden cabin / safe haven shelter
  const cabinGroup = new THREE.Group();
  const woodMat = new THREE.MeshStandardMaterial({ color: '#4c3526', roughness: 0.88 });
  const roofMat = new THREE.MeshStandardMaterial({ color: '#24292f', roughness: 0.78 });
  const windowMat = new THREE.MeshStandardMaterial({
    color: '#ffcf7d',
    emissive: '#ff9d3b',
    emissiveIntensity: 2.2,
    roughness: 0.25,
  });

  const body = new THREE.Mesh(new THREE.BoxGeometry(5.6, 3.2, 4.4), woodMat);
  body.position.y = 1.6;
  body.castShadow = true;
  body.receiveShadow = true;
  cabinGroup.add(body);

  const roof = new THREE.Mesh(new THREE.ConeGeometry(4.4, 2.2, 4), roofMat);
  roof.position.y = 4.3;
  roof.rotation.y = Math.PI / 4;
  roof.castShadow = true;
  cabinGroup.add(roof);

  const winFront = new THREE.Mesh(new THREE.PlaneGeometry(1.4, 1.1), windowMat);
  winFront.position.set(0, 1.85, 2.21);
  cabinGroup.add(winFront);

  const porchLight = new THREE.PointLight('#ff9b44', 18, 22, 1.6);
  porchLight.position.set(0, 2.4, 2.9);
  porchLight.castShadow = true;
  cabinGroup.add(porchLight);

  const cabinPos = new THREE.Vector3(-4.5, terrainHeight(-4.5, -5.5), -5.5);
  world.createEntity('Safe Haven Cabin', {
    object3D: cabinGroup,
    transform: {
      position: cabinPos,
      rotation: new THREE.Euler(0, 0.35, 0),
      scale: new THREE.Vector3(1, 1, 1),
    },
    light: {
      light: porchLight,
      baseIntensity: 18,
      flicker: { speed: 6.5, amount: 2.4, phase: 0.4 },
    },
    tags: new Set(['structure', 'light-source']),
  });

  // 4. Lighthouse / Watchtower with rotating volumetric beacon
  const towerGroup = new THREE.Group();
  const stoneMat = new THREE.MeshStandardMaterial({ color: '#707b87', roughness: 0.85 });
  const towerBody = new THREE.Mesh(new THREE.CylinderGeometry(1.1, 1.8, 12, 12), stoneMat);
  towerBody.position.y = 6;
  towerBody.castShadow = true;
  towerBody.receiveShadow = true;
  towerGroup.add(towerBody);

  const lanternGlass = new THREE.Mesh(
    new THREE.CylinderGeometry(0.95, 0.95, 1.6, 12),
    new THREE.MeshStandardMaterial({
      color: '#fff1c1',
      emissive: '#ffcf70',
      emissiveIntensity: 3.0,
    })
  );
  lanternGlass.position.y = 12.8;
  towerGroup.add(lanternGlass);

  const towerCap = new THREE.Mesh(new THREE.ConeGeometry(1.3, 1.5, 12), roofMat);
  towerCap.position.y = 14.3;
  towerGroup.add(towerCap);

  const beaconPivot = new THREE.Group();
  beaconPivot.position.y = 12.8;
  const beaconSpot = new THREE.SpotLight('#ffe2a8', 110, 95, Math.PI / 7, 0.6, 1.1);
  const beaconTarget = new THREE.Object3D();
  beaconTarget.position.set(0, -2.5, 25);
  beaconPivot.add(beaconSpot);
  beaconPivot.add(beaconTarget);
  beaconSpot.target = beaconTarget;

  const beamCone = new THREE.Mesh(
    new THREE.ConeGeometry(4.2, 26, 20, 1, true),
    new THREE.MeshBasicMaterial({
      color: '#ffe2a8',
      transparent: true,
      opacity: 0.08,
      side: THREE.DoubleSide,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    })
  );
  beamCone.rotation.x = -Math.PI / 2;
  beamCone.position.set(0, -1.2, 13);
  beaconPivot.add(beamCone);
  towerGroup.add(beaconPivot);

  const towerPos = new THREE.Vector3(11.5, terrainHeight(11.5, -9), -9);
  world.createEntity('Watchtower Beacon', {
    object3D: towerGroup,
    transform: {
      position: towerPos,
      rotation: new THREE.Euler(),
      scale: new THREE.Vector3(1, 1, 1),
    },
    behavior: {
      onUpdate: (_entity, dt) => {
        beaconPivot.rotation.y += dt * 0.55;
      },
    },
    tags: new Set(['structure', 'animated', 'light-source']),
  });

  // 5. Streetlamp at the clearing crossroads
  const lampGroup = new THREE.Group();
  const poleMat = new THREE.MeshStandardMaterial({ color: '#262b30', metalness: 0.7, roughness: 0.35 });
  const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.13, 6.2, 8), poleMat);
  pole.position.y = 3.1;
  pole.castShadow = true;
  lampGroup.add(pole);

  const arm = new THREE.Mesh(new THREE.BoxGeometry(1.3, 0.1, 0.1), poleMat);
  arm.position.set(0.6, 6.1, 0);
  lampGroup.add(arm);

  const bulb = new THREE.Mesh(
    new THREE.SphereGeometry(0.22, 12, 10),
    new THREE.MeshStandardMaterial({
      color: '#fff6da',
      emissive: '#ffd580',
      emissiveIntensity: 3.5,
    })
  );
  bulb.position.set(1.15, 5.95, 0);
  lampGroup.add(bulb);

  const lampSpot = new THREE.SpotLight('#ffd685', 55, 28, Math.PI / 3.2, 0.55, 1.4);
  lampSpot.position.set(1.15, 5.9, 0);
  lampSpot.castShadow = true;
  const lampTarget = new THREE.Object3D();
  lampTarget.position.set(1.15, 0, 0);
  lampGroup.add(lampSpot);
  lampGroup.add(lampTarget);
  lampSpot.target = lampTarget;

  world.createEntity('Safe Haven Streetlamp', {
    object3D: lampGroup,
    transform: {
      position: new THREE.Vector3(1.5, terrainHeight(1.5, 2.2), 2.2),
      rotation: new THREE.Euler(0, -0.4, 0),
      scale: new THREE.Vector3(1, 1, 1),
    },
    light: {
      light: lampSpot,
      baseIntensity: 55,
      flicker: { speed: 11.0, amount: 4.5, phase: 2.1 },
    },
    tags: new Set(['prop', 'light-source']),
  });

  // 6. Floating Manuscript Page (collectible prop demo)
  const pageGroup = new THREE.Group();
  const pageMesh = new THREE.Mesh(
    new THREE.PlaneGeometry(0.45, 0.62),
    new THREE.MeshStandardMaterial({
      color: '#f5efe0',
      emissive: '#ffdca4',
      emissiveIntensity: 0.75,
      side: THREE.DoubleSide,
      roughness: 0.6,
    })
  );
  pageGroup.add(pageMesh);
  const pageLight = new THREE.PointLight('#ffdf9e', 4.5, 7);
  pageGroup.add(pageLight);

  const basePageY = terrainHeight(2.6, 2.3) + 1.5;
  world.createEntity('Manuscript Page #01', {
    object3D: pageGroup,
    transform: {
      position: new THREE.Vector3(2.6, basePageY, 2.3),
      rotation: new THREE.Euler(0.15, 0, 0.08),
      scale: new THREE.Vector3(1, 1, 1),
    },
    behavior: {
      onUpdate: (entity, dt, elapsed) => {
        if (!entity.components.transform) return;
        entity.components.transform.rotation.y += dt * 1.1;
        entity.components.transform.position.y = basePageY + Math.sin(elapsed * 2.2) * 0.22;
      },
    },
    tags: new Set(['prop', 'animated']),
  });

  // 7. Instanced Conifer Pine Forest around the clearing
  const forestGroup = new THREE.Group();
  const trunkMat = new THREE.MeshStandardMaterial({ color: '#3b281c', roughness: 0.95 });
  const needleMat = new THREE.MeshStandardMaterial({ color: '#173021', roughness: 0.88 });

  const treeCoords: Array<[number, number, number]> = [];
  let seed = 1337;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };

  for (let i = 0; i < 85; i++) {
    const angle = rand() * Math.PI * 2;
    const radius = 11 + rand() * 44;
    const x = Math.cos(angle) * radius;
    const z = Math.sin(angle) * radius;
    if (z > 13) continue; // Keep lake open
    if (Math.hypot(x - 11.5, z + 9) < 4.5) continue; // Keep watchtower clear
    if (Math.hypot(x + 4.5, z + 5.5) < 5.2) continue; // Keep cabin clear
    const scale = 0.75 + rand() * 1.15;
    treeCoords.push([x, z, scale]);
  }

  const trunkGeo = new THREE.CylinderGeometry(0.18, 0.34, 3.2, 6);
  const cone1Geo = new THREE.ConeGeometry(1.9, 4.4, 7);
  const cone2Geo = new THREE.ConeGeometry(1.35, 3.6, 7);

  const trunks = new THREE.InstancedMesh(trunkGeo, trunkMat, treeCoords.length);
  const lowerFoliage = new THREE.InstancedMesh(cone1Geo, needleMat, treeCoords.length);
  const upperFoliage = new THREE.InstancedMesh(cone2Geo, needleMat, treeCoords.length);
  trunks.castShadow = true;
  lowerFoliage.castShadow = true;
  upperFoliage.castShadow = true;
  lowerFoliage.receiveShadow = true;

  const dummy = new THREE.Object3D();
  treeCoords.forEach(([x, z, s], idx) => {
    const y = terrainHeight(x, z);
    dummy.position.set(x, y + 1.5 * s, z);
    dummy.scale.setScalar(s);
    dummy.rotation.set(0, idx * 0.7, 0);
    dummy.updateMatrix();
    trunks.setMatrixAt(idx, dummy.matrix);

    dummy.position.set(x, y + 4.2 * s, z);
    dummy.updateMatrix();
    lowerFoliage.setMatrixAt(idx, dummy.matrix);

    dummy.position.set(x, y + 6.5 * s, z);
    dummy.updateMatrix();
    upperFoliage.setMatrixAt(idx, dummy.matrix);
  });

  forestGroup.add(trunks, lowerFoliage, upperFoliage);
  world.createEntity(`Pine Forest (${treeCoords.length} trees)`, {
    object3D: forestGroup,
    tags: new Set(['foliage', 'environment']),
  });

  // 8. Atmospheric drifting mist/firefly particles
  const particleCount = 260;
  const pPositions = new Float32Array(particleCount * 3);
  for (let i = 0; i < particleCount; i++) {
    pPositions[i * 3] = (rand() - 0.5) * 55;
    pPositions[i * 3 + 1] = 0.4 + rand() * 8.5;
    pPositions[i * 3 + 2] = (rand() - 0.5) * 55;
  }
  const pGeo = new THREE.BufferGeometry();
  pGeo.setAttribute('position', new THREE.BufferAttribute(pPositions, 3));
  const pMat = new THREE.PointsMaterial({
    color: '#cfe3ff',
    size: 0.14,
    transparent: true,
    opacity: 0.55,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const particles = new THREE.Points(pGeo, pMat);
  world.createEntity('Atmospheric Mist Motes', {
    object3D: particles,
    behavior: {
      onUpdate: (_entity, dt) => {
        particles.rotation.y += dt * 0.03;
      },
    },
    tags: new Set(['fx', 'animated']),
  });
}
