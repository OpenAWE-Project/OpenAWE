/* DuMalEngine (fork of OpenAWE) - A reimplementation of Remedy's Alan Wake Engine
 *
 * DuMalEngine is the legal property of its developers, whose names
 * can be found in the AUTHORS file distributed with this source
 * distribution.
 *
 * DuMalEngine is free software; you can redistribute it and/or
 * modify it under the terms of the GNU General Public License
 * as published by the Free Software Foundation; either version 3
 * of the License, or (at your option) any later version.
 *
 * DuMalEngine is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with DuMalEngine. If not, see <http://www.gnu.org/licenses/>.
 */

#include <cmath>
#include <cstdint>
#include <cstring>
#include <filesystem>
#include <iostream>
#include <limits>
#include <string>
#include <vector>

#include <CLI/CLI.hpp>
#include <glm/glm.hpp>

#define TINYGLTF_IMPLEMENTATION
#define TINYGLTF_NO_STB_IMAGE
#define TINYGLTF_NO_STB_IMAGE_WRITE
#include "3rdparty/tinygltf/tiny_gltf.h"

#include "src/common/readfile.h"
#include "src/awe/binmshfile.h"

namespace {

size_t attributeByteSize(AWE::BINMSHFile::AttributeType type) {
	switch (type) {
		case AWE::BINMSHFile::kFloat3:  return 12;
		case AWE::BINMSHFile::kShort4F: return 8;
		case AWE::BINMSHFile::kShort2F: return 4;
		case AWE::BINMSHFile::kByte4F:  return 4;
		case AWE::BINMSHFile::kByte4I:  return 4;
	}
	return 0;
}

template<typename T>
T readLE(const std::vector<byte> &buf, size_t offset) {
	T val{};
	std::memcpy(&val, buf.data() + offset, sizeof(T));
	return val;
}

void padBuffer4(std::vector<unsigned char> &buf) {
	while (buf.size() % 4 != 0)
		buf.push_back(0);
}

int addAccessor(
	tinygltf::Model &model,
	std::vector<unsigned char> &binData,
	const void *data,
	size_t byteLen,
	size_t count,
	int componentType,
	int type,
	int target,
	const std::vector<double> &minValues = {},
	const std::vector<double> &maxValues = {}
) {
	padBuffer4(binData);
	const size_t byteOffset = binData.size();
	binData.resize(byteOffset + byteLen);
	if (byteLen > 0)
		std::memcpy(binData.data() + byteOffset, data, byteLen);

	tinygltf::BufferView bv;
	bv.buffer = 0;
	bv.byteOffset = byteOffset;
	bv.byteLength = byteLen;
	bv.target = target;
	const int bvIndex = static_cast<int>(model.bufferViews.size());
	model.bufferViews.push_back(bv);

	tinygltf::Accessor acc;
	acc.bufferView = bvIndex;
	acc.byteOffset = 0;
	acc.componentType = componentType;
	acc.count = count;
	acc.type = type;
	acc.minValues = minValues;
	acc.maxValues = maxValues;
	const int accIndex = static_cast<int>(model.accessors.size());
	model.accessors.push_back(acc);
	return accIndex;
}

} // namespace

int main(int argc, char **argv) {
	CLI::App app("Convert Remedy .binmsh/.binfbx mesh files to glTF 2.0 / GLB for Three.js", "binmsh2gltf");

	std::string inputPath;
	std::string outputPath;
	int targetLod = 0;
	bool writeTextGltf = false;

	app.add_option("input", inputPath, "Path to the .binmsh or .binfbx file")
		->check(CLI::ExistingFile)
		->required();
	app.add_option("-o,--output", outputPath, "Output .glb or .gltf path");
	app.add_option("--lod", targetLod, "LOD level to export (-1 exports all LODs)")
		->default_val(0);
	app.add_flag("--gltf", writeTextGltf, "Export human-readable .gltf instead of binary .glb");

	CLI11_PARSE(app, argc, argv);

	std::filesystem::path inFile(inputPath);
	if (outputPath.empty()) {
		outputPath = inFile.stem().string() + (writeTextGltf ? ".gltf" : ".glb");
	}

	try {
		Common::ReadFile stream(inputPath);
		AWE::BINMSHFile binmsh(stream);

		const auto &vbuf = binmsh.getVertexData();
		const auto &ibuf = binmsh.getIndexData();

		tinygltf::Model model;
		model.asset.version = "2.0";
		model.asset.generator = "DuMalEngine binmsh2gltf";

		std::vector<unsigned char> binData;

		tinygltf::Mesh gltfMesh;
		gltfMesh.name = inFile.stem().string();

		size_t exportedParts = 0;
		for (size_t partIdx = 0; partIdx < binmsh.getMeshs().size(); ++partIdx) {
			const auto &part = binmsh.getMeshs()[partIdx];
			if (targetLod >= 0 && static_cast<int>(part.lod) != targetLod)
				continue;

			size_t stride = 0;
			std::vector<size_t> attrOffsets;
			attrOffsets.reserve(part.attributes.size());
			for (const auto &attr : part.attributes) {
				attrOffsets.push_back(stride);
				stride += attributeByteSize(attr.type);
			}
			if (stride == 0 || part.vertexCount == 0 || part.indicesCount == 0)
				continue;

			std::vector<float> positions;
			std::vector<float> normals;
			std::vector<float> uvs0;
			std::vector<float> colors;
			positions.reserve(part.vertexCount * 3);

			bool hasNormal = false;
			bool hasUV0 = false;
			bool hasColor = false;
			size_t posOffset = 0, normOffset = 0, uv0Offset = 0, colorOffset = 0;
			AWE::BINMSHFile::AttributeType posType = AWE::BINMSHFile::kFloat3;
			AWE::BINMSHFile::AttributeType normType = AWE::BINMSHFile::kShort4F;
			AWE::BINMSHFile::AttributeType uv0Type = AWE::BINMSHFile::kShort2F;
			AWE::BINMSHFile::AttributeType colorType = AWE::BINMSHFile::kByte4F;
			bool hasPosition = false;

			for (size_t a = 0; a < part.attributes.size(); ++a) {
				const auto &attr = part.attributes[a];
				if (attr.usage == AWE::BINMSHFile::kPosition && !hasPosition) {
					hasPosition = true;
					posOffset = attrOffsets[a];
					posType = attr.type;
				} else if (attr.usage == AWE::BINMSHFile::kNormal && !hasNormal) {
					hasNormal = true;
					normOffset = attrOffsets[a];
					normType = attr.type;
				} else if (attr.usage == AWE::BINMSHFile::kTexCoord && !hasUV0) {
					hasUV0 = true;
					uv0Offset = attrOffsets[a];
					uv0Type = attr.type;
				} else if (attr.usage == AWE::BINMSHFile::kColor && !hasColor) {
					hasColor = true;
					colorOffset = attrOffsets[a];
					colorType = attr.type;
				}
			}

			if (!hasPosition)
				continue;

			if (hasNormal) normals.reserve(part.vertexCount * 3);
			if (hasUV0) uvs0.reserve(part.vertexCount * 2);
			if (hasColor) colors.reserve(part.vertexCount * 4);

			double minPos[3] = {
				std::numeric_limits<double>::max(),
				std::numeric_limits<double>::max(),
				std::numeric_limits<double>::max()
			};
			double maxPos[3] = {
				std::numeric_limits<double>::lowest(),
				std::numeric_limits<double>::lowest(),
				std::numeric_limits<double>::lowest()
			};

			for (uint32_t v = 0; v < part.vertexCount; ++v) {
				const size_t base = static_cast<size_t>(part.vertexOffset) + static_cast<size_t>(v) * stride;
				if (base + stride > vbuf.size())
					break;

				// Position
				float px = 0.0f, py = 0.0f, pz = 0.0f;
				if (posType == AWE::BINMSHFile::kFloat3) {
					px = readLE<float>(vbuf, base + posOffset);
					py = readLE<float>(vbuf, base + posOffset + 4);
					pz = readLE<float>(vbuf, base + posOffset + 8);
				} else if (posType == AWE::BINMSHFile::kShort4F) {
					px = static_cast<float>(readLE<int16_t>(vbuf, base + posOffset)) / 32767.0f;
					py = static_cast<float>(readLE<int16_t>(vbuf, base + posOffset + 2)) / 32767.0f;
					pz = static_cast<float>(readLE<int16_t>(vbuf, base + posOffset + 4)) / 32767.0f;
				}
				positions.push_back(px);
				positions.push_back(py);
				positions.push_back(pz);
				minPos[0] = std::min(minPos[0], static_cast<double>(px));
				minPos[1] = std::min(minPos[1], static_cast<double>(py));
				minPos[2] = std::min(minPos[2], static_cast<double>(pz));
				maxPos[0] = std::max(maxPos[0], static_cast<double>(px));
				maxPos[1] = std::max(maxPos[1], static_cast<double>(py));
				maxPos[2] = std::max(maxPos[2], static_cast<double>(pz));

				if (hasNormal) {
					glm::vec3 n(0.0f, 1.0f, 0.0f);
					if (normType == AWE::BINMSHFile::kShort4F) {
						n.x = static_cast<float>(readLE<int16_t>(vbuf, base + normOffset)) / 32767.0f;
						n.y = static_cast<float>(readLE<int16_t>(vbuf, base + normOffset + 2)) / 32767.0f;
						n.z = static_cast<float>(readLE<int16_t>(vbuf, base + normOffset + 4)) / 32767.0f;
					} else if (normType == AWE::BINMSHFile::kByte4F) {
						n.x = (static_cast<float>(vbuf[base + normOffset]) / 255.0f) * 2.0f - 1.0f;
						n.y = (static_cast<float>(vbuf[base + normOffset + 1]) / 255.0f) * 2.0f - 1.0f;
						n.z = (static_cast<float>(vbuf[base + normOffset + 2]) / 255.0f) * 2.0f - 1.0f;
					} else if (normType == AWE::BINMSHFile::kFloat3) {
						n.x = readLE<float>(vbuf, base + normOffset);
						n.y = readLE<float>(vbuf, base + normOffset + 4);
						n.z = readLE<float>(vbuf, base + normOffset + 8);
					}
					const float len = glm::length(n);
					if (len > 1e-6f) n /= len;
					else n = glm::vec3(0.0f, 1.0f, 0.0f);
					normals.push_back(n.x);
					normals.push_back(n.y);
					normals.push_back(n.z);
				}

				if (hasUV0) {
					float u = 0.0f, vCoord = 0.0f;
					if (uv0Type == AWE::BINMSHFile::kShort2F || uv0Type == AWE::BINMSHFile::kShort4F) {
						u = static_cast<float>(readLE<int16_t>(vbuf, base + uv0Offset)) / 4096.0f;
						vCoord = static_cast<float>(readLE<int16_t>(vbuf, base + uv0Offset + 2)) / 4096.0f;
					} else if (uv0Type == AWE::BINMSHFile::kFloat3) {
						u = readLE<float>(vbuf, base + uv0Offset);
						vCoord = readLE<float>(vbuf, base + uv0Offset + 4);
					}
					uvs0.push_back(u);
					uvs0.push_back(vCoord);
				}

				if (hasColor) {
					if (colorType == AWE::BINMSHFile::kByte4F || colorType == AWE::BINMSHFile::kByte4I) {
						colors.push_back(static_cast<float>(vbuf[base + colorOffset]) / 255.0f);
						colors.push_back(static_cast<float>(vbuf[base + colorOffset + 1]) / 255.0f);
						colors.push_back(static_cast<float>(vbuf[base + colorOffset + 2]) / 255.0f);
						colors.push_back(static_cast<float>(vbuf[base + colorOffset + 3]) / 255.0f);
					} else {
						colors.push_back(1.0f);
						colors.push_back(1.0f);
						colors.push_back(1.0f);
						colors.push_back(1.0f);
					}
				}
			}

			const size_t actualVertexCount = positions.size() / 3;
			if (actualVertexCount == 0)
				continue;

			// Read indices
			std::vector<uint16_t> indices;
			indices.reserve(part.indicesCount);
			for (uint32_t i = 0; i < part.indicesCount; ++i) {
				const size_t idxByte = static_cast<size_t>(part.indicesOffset) + static_cast<size_t>(i) * 2;
				if (idxByte + 2 > ibuf.size())
					break;
				indices.push_back(readLE<uint16_t>(ibuf, idxByte));
			}

			// Material
			tinygltf::Material mat;
			mat.name = part.material.name.empty()
				? ("material_" + std::to_string(partIdx))
				: part.material.name;
			mat.doubleSided = (part.material.cullMode == AWE::BINMSHFile::kCullNone);
			if (part.material.blendMode != AWE::BINMSHFile::kBlendNone)
				mat.alphaMode = "BLEND";
			mat.pbrMetallicRoughness.baseColorFactor = {0.82, 0.84, 0.88, 1.0};
			mat.pbrMetallicRoughness.metallicFactor = 0.1;
			mat.pbrMetallicRoughness.roughnessFactor = 0.7;

			tinygltf::Value::Object extras;
			extras["shader"] = tinygltf::Value(part.material.shader);
			extras["properties"] = tinygltf::Value(static_cast<int>(part.material.properties));
			extras["lod"] = tinygltf::Value(static_cast<int>(part.lod));
			mat.extras = tinygltf::Value(extras);

			const int matIndex = static_cast<int>(model.materials.size());
			model.materials.push_back(mat);

			// Build glTF primitive
			tinygltf::Primitive prim;
			prim.mode = TINYGLTF_MODE_TRIANGLES;
			prim.material = matIndex;

			prim.attributes["POSITION"] = addAccessor(
				model, binData, positions.data(), positions.size() * sizeof(float),
				actualVertexCount, TINYGLTF_COMPONENT_TYPE_FLOAT, TINYGLTF_TYPE_VEC3,
				TINYGLTF_TARGET_ARRAY_BUFFER,
				{minPos[0], minPos[1], minPos[2]},
				{maxPos[0], maxPos[1], maxPos[2]}
			);

			if (hasNormal && normals.size() == actualVertexCount * 3) {
				prim.attributes["NORMAL"] = addAccessor(
					model, binData, normals.data(), normals.size() * sizeof(float),
					actualVertexCount, TINYGLTF_COMPONENT_TYPE_FLOAT, TINYGLTF_TYPE_VEC3,
					TINYGLTF_TARGET_ARRAY_BUFFER
				);
			}

			if (hasUV0 && uvs0.size() == actualVertexCount * 2) {
				prim.attributes["TEXCOORD_0"] = addAccessor(
					model, binData, uvs0.data(), uvs0.size() * sizeof(float),
					actualVertexCount, TINYGLTF_COMPONENT_TYPE_FLOAT, TINYGLTF_TYPE_VEC2,
					TINYGLTF_TARGET_ARRAY_BUFFER
				);
			}

			if (hasColor && colors.size() == actualVertexCount * 4) {
				prim.attributes["COLOR_0"] = addAccessor(
					model, binData, colors.data(), colors.size() * sizeof(float),
					actualVertexCount, TINYGLTF_COMPONENT_TYPE_FLOAT, TINYGLTF_TYPE_VEC4,
					TINYGLTF_TARGET_ARRAY_BUFFER
				);
			}

			if (!indices.empty()) {
				prim.indices = addAccessor(
					model, binData, indices.data(), indices.size() * sizeof(uint16_t),
					indices.size(), TINYGLTF_COMPONENT_TYPE_UNSIGNED_SHORT, TINYGLTF_TYPE_SCALAR,
					TINYGLTF_TARGET_ELEMENT_ARRAY_BUFFER
				);
			}

			gltfMesh.primitives.push_back(prim);
			exportedParts++;
		}

		tinygltf::Buffer buffer;
		buffer.data = std::move(binData);
		model.buffers.push_back(std::move(buffer));

		model.meshes.push_back(std::move(gltfMesh));

		tinygltf::Node rootNode;
		rootNode.name = inFile.stem().string();
		rootNode.mesh = 0;
		model.nodes.push_back(rootNode);

		tinygltf::Scene scene;
		scene.name = "DuMalEngineScene";
		scene.nodes.push_back(0);
		model.scenes.push_back(scene);
		model.defaultScene = 0;

		tinygltf::TinyGLTF writer;
		const bool ok = writer.WriteGltfSceneToFile(
			&model,
			outputPath,
			true,
			true,
			writeTextGltf,
			!writeTextGltf
		);

		if (!ok) {
			std::cerr << "Failed to write glTF file: " << outputPath << std::endl;
			return EXIT_FAILURE;
		}

		std::cout << "Exported " << exportedParts << " mesh part(s) to " << outputPath << std::endl;
	} catch (const std::exception &e) {
		std::cerr << "Error converting " << inputPath << ": " << e.what() << std::endl;
		return EXIT_FAILURE;
	}

	return EXIT_SUCCESS;
}
