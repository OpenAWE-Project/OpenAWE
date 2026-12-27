/* OpenAWE - A reimplementation of Remedys Alan Wake Engine
*
 * OpenAWE is the legal property of its developers, whose names
 * can be found in the AUTHORS file distributed with this source
 * distribution.
 *
 * OpenAWE is free software; you can redistribute it and/or
 * modify it under the terms of the GNU General Public License
 * as published by the Free Software Foundation; either version 3
 * of the License, or (at your option) any later version.
 *
 * OpenAWE is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with OpenAWE. If not, see <http://www.gnu.org/licenses/>.
 */

#pragma once

#include <glm/glm.hpp>

namespace Common {

/*!
 * \brief Util class for representing a axis aligned bounding box
 *
 * This class represents an axis aligned bounding box and has helper functions to test if
 * a point is contained in the box
 */
struct BoundBox {
	float xmin, ymin, zmin;
	float xmax, ymax, zmax;

	BoundBox() {}

	BoundBox(const glm::vec3 &v1, const glm::vec3 &v2) {
		xmin = std::min(v1.x, v2.x);
		ymin = std::min(v1.y, v2.y);
		zmin = std::min(v1.z, v2.z);
		xmax = std::max(v1.x, v2.x);
		ymax = std::max(v1.y, v2.y);
		zmax = std::max(v1.z, v2.z);
	}

	[[nodiscard]] bool isInside(const glm::vec3 &p, float margin = 0.00001) const {
		return
			xmin - margin <= p.x && p.x <= xmax + margin &&
			ymin - margin <= p.y && p.y <= ymax + margin &&
			zmin - margin <= p.z && p.z <= zmax + margin;
	}
};

/**
 * \brief Util class for represnting a bounding sphere
 *
 * This class represents a bound sphere combining a position and a radius for describing the sphere
 */
struct BoundSphere {
	glm::vec3 position;
	float radius;

	/**
	 * Test if a given bound sphere intersects this bound sphere
	 *
	 * \param boundSphere The bound sphere to test if it intersects this bound sphere
	 * \return If the given bound sphere intersects this boundsphere
	 */
	[[nodiscard]] bool intersect(const BoundSphere &boundSphere) const {
		return glm::distance(position, boundSphere.position) < radius + boundSphere.radius;
	}

	/**
	 * Check if a given position is inside this bounding sphere
	 *
	 * \param v The position to test if it is inside the bounding sphere
	 * \return If the position is inside the bounding sphere
	 */
	[[nodiscard]] bool contains(const glm::vec3 &v) const {
		return glm::distance(position, v) <= radius;
	}

	/**
	 * Check if a given bounding sphere is completely contained in this counding sphere
	 *
	 * \param s The sphere to test if it is contained in this sphere
	 * \return If the given sphere is contained in this bounding sphere
	 */
	[[nodiscard]] bool contains(const BoundSphere &s) const {
		return glm::distance(position, s.position) + s.radius <= radius;
	}
};

/*!
 * Combine two bounding spheres into one, encapsulating both
 *
 * \param sphere1 The first sphere
 * \param sphere2 The second sphere
 * \return The newly created combined sphere
 *
 * \note Algorithm taken from
 * https://github.com/sharpdx/SharpDX/blob/master/Source/SharpDX.Mathematics/BoundingSphere.cs
 */
inline BoundSphere combine(BoundSphere sphere1, BoundSphere sphere2) {
	if (sphere1.contains(sphere2))
		return sphere1;
	if (sphere2.contains(sphere1))
		return sphere2;

	const auto diff = sphere2.position - sphere1.position;
	const auto length = glm::length(diff);
	const auto radius1 = sphere1.radius;
	const auto radius2 = sphere2.radius;

	const auto dir = glm::normalize(diff);
	const auto min = std::min(-radius1, length - radius2);
	const auto max = (std::max(radius1, length + radius2) - min) * 0.5f;

	return {sphere1.position + dir * (max + min), max};
}

} // End of namespace Common
