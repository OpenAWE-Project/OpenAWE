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

#include "src/common/types.h"

#include "src/platform/procaddress.h"

#if OS_IOS
#include <dlfcn.h>
#endif

#if OS_LINUX || OS_MACOS || OS_WINDOWS
#include <GLFW/glfw3.h>
#endif

namespace Platform {

#if OS_LINUX || OS_MACOS || OS_WINDOWS

void *getProcAddressGL(const char *name) {
	return reinterpret_cast<void*>(glfwGetProcAddress(name));
}

#elif OS_IOS

void* getProcAddressGL(const char* name) {
	// For iOS we just load the proc address by dlsym out of the default context
	return dlsym(RTLD_DEFAULT, name);
}

#else

void* getProcAddressGL(const char* name) {
	// For every other system, we just return a nullptr always by default
	return nullptr;
}

#endif

} // End of namespace Platform
