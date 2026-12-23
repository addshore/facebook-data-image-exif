"""Launch the exact assembled JAR, then copy it to its release asset name."""
import pathlib
import shutil
import subprocess
import sys
import zipfile

platform = sys.argv[1]
jar = pathlib.Path("target/facebook-data-image-exif-jar-with-dependencies.jar")
native_library = {
    "linux-x64": "libglass.so",
    "windows-x64": "glass.dll",
    "macos-x64": "libglass.dylib",
    "macos-arm64": "libglass.dylib",
}[platform]
with zipfile.ZipFile(jar) as archive:
    if native_library not in archive.namelist():
        raise RuntimeError(f"Missing {native_library} in {jar}")

subprocess.run(["java", "-version"], check=True)
result = subprocess.run(
    ["java", "-jar", str(jar), "--smoke-test"],
    stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, timeout=60
)
print(result.stdout)
result.check_returncode()
if "SMOKE_TEST_OK " not in result.stdout:
    raise RuntimeError("Application did not confirm that the main window opened")
dest = pathlib.Path("dist") / f"facebook-data-image-exif-{platform}.jar"
dest.parent.mkdir(exist_ok=True)
shutil.copyfile(jar, dest)
print(f"Verified release artifact: {dest}")
