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

#include <GLFW/glfw3.h>
#include <spdlog/spdlog.h>
#include <imgui_impl_glfw.h>

#include "src/common/types.h"

#include "src/platform/platform.h"

static_assert((GLFW_VERSION_MAJOR == 3 && GLFW_VERSION_MINOR >= 4) || GLFW_VERSION_MAJOR > 3,
              "GLFW >= 3.4.0 is required");

static void monitorCallback(GLFWmonitor* monitor, int event);
static void errorCallback(int code, const char *description);

namespace Platform {
Platform::Platform() {
	glfwSetErrorCallback(&Platform::errorCallback);
}

void Platform::forceX11(bool enabled) {
	_forceX11 = enabled;
}

void Platform::init() {
	spdlog::info("GLFW Info: {}", glfwGetVersionString());

#if OS_LINUX
	if (_forceX11)
		glfwInitHint(GLFW_PLATFORM, GLFW_PLATFORM_X11);
#endif

	int result = glfwInit();
	if (result == GLFW_FALSE)
		throw std::runtime_error("Failed to initialize glfw");

	glfwSetMonitorCallback(&Platform::monitorCallback);
}

void Platform::terminate() {
	glfwTerminate();
}

double Platform::getTime() {
	return glfwGetTime();
}

void Platform::update() {
	glfwPollEvents();
}

void monitorCallback(GLFWmonitor *monitor, int event) {
	ImGui_ImplGlfw_MonitorCallback(monitor, event);
}

void errorCallback(int code, const char *description) {
	spdlog::error("GLFW Error {}: {}", code, description);
}

} // End of namespace Platform
